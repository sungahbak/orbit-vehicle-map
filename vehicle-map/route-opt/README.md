# 경로 최적화 실행기

배차 요청을 Google Route Optimization API 로 풀고, 요약을 S3 에 쌓아 지도의 **최적화** 탭에서 봅니다.

```
S3 route-opt/requests/ → (8MB 초과·묶음은 GCS) → Google → S3 route-opt/raw/ · summary/ → Athena → CSV → 지도
```

> 실제 Google·AWS 계정으로는 아직 실행하지 않았습니다. 가짜 응답으로 시험했습니다.

## 한국에서 쓸 때

Google 자동차 경로는 아직 [한국을 지원하지 않습니다](https://developers.google.com/maps/coverage) (2026-12 확인). 요청에 둘 중 하나가 없으면 실행기가 멈춥니다.

- `useGeodesicDistances`: 직선거리와 일정한 속도로 계산. `sample_request.json` 이 이 방식입니다
- `durationDistanceMatrices`: 직접 만든 거리표로 계산

## 1. 로그인 없이 확인

```
pip install google-maps-routeoptimization
python pipeline.py --dry-run --job sample_request.json ICN-MICHUHOL commercial multi_stop
```

보낼 방식, 요금 구분, 예상 비용만 나오고 어디에도 접속하지 않습니다.

## 2. 실제 실행 준비

1. Google Cloud 프로젝트에 결제 계정을 연결하고 Route Optimization API 를 켭니다.
2. 실행 계정에 `roles/routeoptimization.editor` 를 줍니다. 비동기와 묶음에는 GCS 버킷 읽기·쓰기도 필요합니다.
3. `gcloud auth application-default login` 으로 로그인합니다. 키 파일을 만들지 않습니다.
4. AWS 실행 계정에 `iam/writer.json`, Athena 조회 계정에 `iam/reader.json` 을 붙입니다.
5. Athena 에서 `athena_table.sql` 을 한 번 실행합니다.

## 3. 실행 (PowerShell)

```powershell
pip install google-maps-routeoptimization google-cloud-storage boto3
$env:GCP_PROJECT_ID = "내-프로젝트"
$env:ORBIT_S3_BUCKET = "orbit-telemetry-datalake-prod-0504"
$env:ORBIT_GCS_BUCKET = "내-gcs-버킷"
$env:ROUTEOPT_ROLE = "editor"
aws s3 cp sample_request.json s3://$env:ORBIT_S3_BUCKET/route-opt/requests/sample.json
python pipeline.py --job route-opt/requests/sample.json ICN-MICHUHOL commercial multi_stop
```

`aws s3 cp` 는 `route-opt/requests/` 에 쓸 수 있는 관리자 계정으로 합니다. `--job` 을 여러 번 쓰면 한 번에 묶어 보냅니다.

지도의 **최적화** 탭에서 **Athena 쿼리 복사** → Athena 실행 → CSV 저장 → **Athena CSV 열기** 순서로 봅니다.

## 비용

배송 건수로 과금합니다. 무료 한도는 매달 차량 1대 요청 5,000건, 2대 이상 요청 1,000건입니다. 넘을 것 같으면 실행기가 멈추고, `--allow-cost` 를 붙여야 진행합니다. 이 실행기가 S3 에 남긴 기록만 세므로 다른 곳에서 쓴 양은 빠집니다. 가격은 2026-12-21에 [가격표](https://developers.google.com/maps/billing-and-pricing/pricing)에서 확인했습니다.

## 시험

```
pip install pytest "moto[s3]" boto3
python -m pytest
```
