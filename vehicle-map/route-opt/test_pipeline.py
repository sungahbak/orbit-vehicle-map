import json
from pathlib import Path
from types import SimpleNamespace as NS

import boto3
import pytest
from google.maps import routeoptimization_v1 as ro
from moto import mock_aws

import pipeline as p

RAW = (Path(__file__).parent / "sample_request.json").read_bytes()
RES = {"routes": [], "metrics": {"aggregatedRouteMetrics": {"totalDuration": "1840s", "travelDistanceMeters": 31250}}}


class Google:
    """가짜 Google: 받은 요청을 기록하고 정해진 답을 GCS 자리에 쓴다."""
    def __init__(self): self.files, self.calls = {}, []
    def bucket(self, _): return self
    def blob(self, n):
        return NS(upload_from_string=lambda b, content_type: self.files.__setitem__(n, b), download_as_bytes=lambda: self.files[n])
    def _op(self, outs):
        for u in outs: self.files[u.split("/", 3)[3]] = json.dumps(RES).encode()
        return NS(operation=NS(name="projects/demo/operations/op123"), result=lambda timeout: None)
    def optimize_tours(self, r, timeout): self.calls.append(r); return ro.OptimizeToursResponse.from_json(json.dumps(RES))
    def optimize_tours_uri(self, r): self.calls.append(r); return self._op([r.output.uri])
    def batch_optimize_tours(self, r): self.calls.append(r); return self._op([c.output_config.gcs_destination.uri for c in r.model_configs])


@pytest.fixture
def env(monkeypatch):
    for k, v in dict(GCP_PROJECT_ID="demo", ORBIT_S3_BUCKET="lake", ORBIT_GCS_BUCKET="gcs", ROUTEOPT_ROLE="editor", AWS_DEFAULT_REGION="us-east-1",
                     AWS_ACCESS_KEY_ID="x", AWS_SECRET_ACCESS_KEY="x").items(): monkeypatch.setenv(k, v)
    with mock_aws():
        s3 = boto3.client("s3"); s3.create_bucket(Bucket="lake"); s3.put_object(Bucket="lake", Key="r.json", Body=RAW)
        yield s3


def run(s3, g, n=1, *extra):
    return p.main([*(["--job", "r.json", "ICN", "commercial", "multi_stop"] * n), *extra], s3=s3, client=g, gcs=g)


@pytest.mark.parametrize("sku,n,want", [("fleet_enterprise", 1000, 0), ("fleet_enterprise", 1180, 5.4), ("single_vehicle_pro", 5000, 0),
                                        ("single_vehicle_pro", 6000, 10), ("fleet_enterprise", 200_000, 99 * 30 + 100 * 14)])
def test_cost(sku, n, want): assert p.month_cost(sku, n) == pytest.approx(want)


def test_sync(env):
    g = Google(); row = run(env, g)[0]
    assert (row["execution_mode"], row["duration_sec"], row["distance_km"], row["shipment_count"], row["sku_tier"]) == ("sync", 1840, 31.25, 6, "single_vehicle_pro")
    assert g.calls[0].parent == "projects/demo" and not g.files
    keys = [o["Key"] for o in env.list_objects_v2(Bucket="lake", Prefix="route-opt/")["Contents"]]
    assert len(keys) == 2 and all("/engine=google_ro/" in k for k in keys)


def test_big_goes_async(env, monkeypatch):
    monkeypatch.setattr(p, "SYNC_LIMIT_MB", 0); row = run(env, Google())[0]
    assert (row["execution_mode"], row["operation_id"]) == ("lro_uri", "op123")


def test_batch(env):
    rows = run(env, Google(), 3)
    assert [r["operation_id"] for r in rows] == ["op123-1", "op123-2", "op123-3"] and rows[0]["execution_mode"] == "batch"


def test_month_usage_and_cost_guard(env, monkeypatch):
    monkeypatch.setitem(p.PRICE, "single_vehicle_pro", [(10, 0), (float("inf"), 10)])
    run(env, Google()); g = Google()
    with pytest.raises(SystemExit): run(env, g)
    assert not g.calls
    assert run(env, g, 1, "--allow-cost")[0]["estimated_cost_usd"] == pytest.approx(0.02)


def test_korea_needs_own_distance():
    r = json.loads(RAW); del r["useGeodesicDistances"], r["geodesicMetersPerSecond"]
    with pytest.raises(ValueError, match="한국"): p.inspect(json.dumps(r).encode())
    assert not p.in_korea(33.59, 130.4) and p.in_korea(33.5, 126.5) and p.in_korea(37.48, 130.9)
