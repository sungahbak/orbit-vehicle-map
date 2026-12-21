"""S3 의 배차 요청을 Google Route Optimization API 로 풀고, 요약을 S3 에 쌓는다.

  S3 route-opt/requests/ → (GCS) → Route Optimization API → S3 route-opt/raw/ · summary/ → Athena → 지도

- 8MB 이하 1건은 바로 풀고(sync), 8MB 를 넘으면 GCS 를 거쳐 비동기로(lro_uri), 2건 이상이면 묶어서(batch) 보낸다.
- 무료 한도를 넘을 것 같으면 멈춘다. 그래도 실행하려면 --allow-cost 를 붙인다.
- 인증은 각 클라우드의 기본 로그인만 쓴다. 키나 토큰을 읽거나 기록하지 않는다.
"""
import argparse
import json
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from google.maps import routeoptimization_v1 as ro

KST = timezone(timedelta(hours=9))
SYNC_LIMIT_MB = 8
PREFIX = "route-opt"
ENGINE = "google_ro"
# 2026-12-21 확인. (이 건수까지, 1,000건당 USD). 첫 구간은 무료 한도
# https://developers.google.com/maps/billing-and-pricing/pricing
PRICE = {
    "single_vehicle_pro": [(5_000, 0), (100_000, 10), (500_000, 4), (1_000_000, 2), (5_000_000, 0.8), (float("inf"), 0.7)],
    "fleet_enterprise": [(1_000, 0), (100_000, 30), (500_000, 14), (1_000_000, 6), (5_000_000, 2.4), (float("inf"), 2.1)],
}


def month_cost(sku, shipments):
    """한 달 배송 건수의 요금(USD)."""
    total, low = 0.0, 0
    for high, per_1000 in PRICE[sku]:
        total += max(0, min(shipments, high) - low) * per_1000 / 1000
        low = high
    return total


def points(model):
    """요청에 나온 모든 좌표 (위도, 경도)."""
    out = []
    for v in model.vehicles:
        for name in ("start", "end"):
            if f"{name}_location" in v:
                out.append(v.__getattr__(f"{name}_location"))
            if f"{name}_waypoint" in v:
                out.append(v.__getattr__(f"{name}_waypoint").location.lat_lng)
    for s in model.shipments:
        for visit in [*s.pickups, *s.deliveries]:
            if "arrival_location" in visit:
                out.append(visit.arrival_location)
            if "arrival_waypoint" in visit:
                out.append(visit.arrival_waypoint.location.lat_lng)
    return [(p.latitude, p.longitude) for p in out if p.latitude or p.longitude]


def in_korea(lat, lng):
    # 대마도와 규슈를 빼려고 남쪽은 동경 129.2도에서 자른다
    return 33 <= lat <= 38.7 and 124.5 <= lng <= (131 if lat >= 34.9 else 129.2)


def inspect(raw):
    """요청을 공식 형식으로 읽고, 화면에 쓸 값을 뽑는다."""
    req = ro.OptimizeToursRequest.from_json(raw)
    model, pts = req.model, points(req.model)
    if not model.shipments or not model.vehicles:
        raise ValueError("model.shipments 와 model.vehicles 가 필요합니다.")
    source = "matrix" if model.duration_distance_matrices else "geodesic" if req.use_geodesic_distances else "google"
    if source == "google" and any(in_korea(*p) for p in pts):
        raise ValueError("Google 자동차 경로는 아직 한국을 지원하지 않습니다. 요청에 useGeodesicDistances(직선거리)나 "
                         "durationDistanceMatrices(직접 만든 거리표)를 넣으세요.")
    mb = len(raw) / 1024 / 1024
    return req, {
        "payload_mb": round(mb, 3),
        "sku_tier": "single_vehicle_pro" if len(model.vehicles) == 1 else "fleet_enterprise",
        "shipment_count": len(model.shipments),
        "vehicle_count": len(model.vehicles),
        "distance_source": source,
        "center_lat": round(sum(p[0] for p in pts) / len(pts), 5) if pts else None,
        "center_lng": round(sum(p[1] for p in pts) / len(pts), 5) if pts else None,
    }, mb


def choose_mode(sizes):
    return "batch" if len(sizes) > 1 else "lro_uri" if sizes[0] > SYNC_LIMIT_MB else "sync"


def month_usage(s3, bucket, month):
    """이 실행기로 이번 달에 이미 쓴 배송 건수. 다른 곳에서 쓴 양은 알 수 없다."""
    used = dict.fromkeys(PRICE, 0)
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=f"{PREFIX}/summary/dt={month}-"):
        for obj in page.get("Contents", []):
            row = json.loads(s3.get_object(Bucket=bucket, Key=obj["Key"])["Body"].read())
            used[row["sku_tier"]] += row["shipment_count"]
    return used


def add_costs(infos, used):
    used = dict(used)
    for i in infos:
        sku, n = i["sku_tier"], i["shipment_count"]
        i["estimated_cost_usd"] = round(month_cost(sku, used[sku] + n) - month_cost(sku, used[sku]), 4)
        used[sku] += n
    return sum(i["estimated_cost_usd"] for i in infos)


def solve(client, gcs, project, gcs_bucket, mode, reqs, raws, run_id, wait):
    """[(operation_id, 응답)] 을 요청 순서대로 돌려준다."""
    parent = f"projects/{project}"
    if mode == "sync":
        reqs[0].parent = parent
        return [(f"sync-{run_id}", client.optimize_tours(reqs[0], timeout=wait))]
    bucket = gcs.bucket(gcs_bucket)
    names = [(f"requests/{run_id}/{i}.json", f"responses/{run_id}/{i}.json") for i in range(len(raws))]
    uri = lambda n: f"gs://{gcs_bucket}/{n}"
    for raw, (src, _) in zip(raws, names):
        bucket.blob(src).upload_from_string(raw, content_type="application/json")
    if mode == "lro_uri":
        op = client.optimize_tours_uri(ro.OptimizeToursUriRequest(
            parent=parent, input=ro.Uri(uri=uri(names[0][0])), output=ro.Uri(uri=uri(names[0][1]))))
    else:
        op = client.batch_optimize_tours(ro.BatchOptimizeToursRequest(parent=parent, model_configs=[
            ro.BatchOptimizeToursRequest.AsyncModelConfig(
                input_config=ro.InputConfig(gcs_source=ro.GcsSource(uri=uri(a)), data_format=ro.DataFormat.JSON),
                output_config=ro.OutputConfig(gcs_destination=ro.GcsDestination(uri=uri(b)), data_format=ro.DataFormat.JSON))
            for a, b in names]))
    # 기다리다 끊겨도 작업을 찾을 수 있게 먼저 남긴다
    print("작업 시작:", op.operation.name, file=sys.stderr)
    op.result(timeout=wait)
    op_id = op.operation.name.split("/")[-1]
    out = [ro.OptimizeToursResponse.from_json(bucket.blob(b).download_as_bytes(), ignore_unknown_fields=True) for _, b in names]
    return [(op_id if len(out) == 1 else f"{op_id}-{i + 1}", r) for i, r in enumerate(out)]


def main(argv=None, s3=None, client=None, gcs=None):
    ap = argparse.ArgumentParser(description="배차 요청을 풀고 요약을 S3 에 쌓는다")
    ap.add_argument("--job", nargs=4, action="append", required=True, metavar=("요청", "지역", "차종", "경로방식"),
                    help="요청은 S3 키. --dry-run 이면 내 컴퓨터의 파일. 여러 번 쓰면 묶어서 보낸다")
    ap.add_argument("--dry-run", action="store_true", help="AWS·Google 에 접속하지 않고 형식, 방식, 비용만 확인")
    ap.add_argument("--allow-cost", action="store_true", help="무료 한도를 넘어도 실행")
    ap.add_argument("--wait", type=int, default=3600, help="결과를 기다리는 시간(초)")
    a = ap.parse_args(argv)

    if a.dry_run:
        raws, used = [Path(j[0]).read_bytes() for j in a.job], dict.fromkeys(PRICE, 0)
    else:
        project, bucket = os.environ["GCP_PROJECT_ID"], os.environ["ORBIT_S3_BUCKET"]
        if s3 is None:
            import boto3
            s3 = boto3.client("s3")
        raws = [s3.get_object(Bucket=bucket, Key=j[0])["Body"].read() for j in a.job]
        used = month_usage(s3, bucket, datetime.now(KST).strftime("%Y-%m"))

    parsed = [inspect(r) for r in raws]
    infos, mode = [p[1] for p in parsed], choose_mode([p[2] for p in parsed])
    cost = add_costs(infos, used)
    print(f"방식 {mode} · 예상 비용 ${cost:.4f} · 이번 달 사용 {used}", file=sys.stderr)
    if a.dry_run:
        print(json.dumps(infos, ensure_ascii=False, indent=2))
        return infos
    if cost > 0 and not a.allow_cost:
        sys.exit("무료 한도를 넘습니다. 실행하려면 --allow-cost 를 붙이세요.")

    if client is None:
        client = ro.RouteOptimizationClient()
    if gcs is None and mode != "sync":
        from google.cloud import storage
        gcs = storage.Client(project=project)
    now, run_id = datetime.now(timezone.utc), uuid.uuid4().hex[:12]
    dt = now.astimezone(KST).strftime("%Y-%m-%d")
    results = solve(client, gcs, project, os.environ.get("ORBIT_GCS_BUCKET"), mode, [p[0] for p in parsed], raws, run_id, a.wait)

    rows = []
    for (_, region, vehicle, route_mode), info, (op_id, res) in zip(a.job, infos, results):
        m = res.metrics.aggregated_route_metrics
        row = {
            "region_code": region, "vehicle_type": vehicle, "route_mode": route_mode,
            "operation_id": op_id, "request_id": run_id, "requested_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "auth_scope": os.environ.get("ROUTEOPT_ROLE", ""),  # 서비스 계정에 준 역할. 직접 적는 값이다
            "execution_mode": mode, **info,
            "duration_sec": m.total_duration.total_seconds(), "distance_km": round(m.travel_distance_meters / 1000, 2),
            "skipped_count": len(res.skipped_shipments),
        }
        part = f"dt={dt}/engine={ENGINE}/{op_id}.json"
        put = lambda kind, body: s3.put_object(Bucket=bucket, Key=f"{PREFIX}/{kind}/{part}", Body=body.encode(), ContentType="application/json")
        put("raw", ro.OptimizeToursResponse.to_json(res, indent=None))
        put("summary", json.dumps(row, ensure_ascii=False))
        rows.append(row)
    print(json.dumps(rows, ensure_ascii=False, indent=2))
    return rows


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError) as e:
        sys.exit(f"환경변수 {e} 가 필요합니다." if isinstance(e, KeyError) else str(e))
