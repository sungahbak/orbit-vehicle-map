# Orbit 차량지도

화면이 두 개이고, 서로 따로 열립니다.

| 파일 | 내용 |
|---|---|
| [`vehicle-map/orbit-route-map-v3.html`](vehicle-map/orbit-route-map-v3.html) | **업데이트 지도**: 차량 OTA 팀 프로젝트 [Orbit](https://github.com/ORBIT-CLOUD-LABS)의 가상 차량이 가까운 다운로드 서버(Edge)를 제때 배정받는지, 어느 지역에서 업데이트가 실패하는지 봅니다 |
| [`route-finder/index.html`](route-finder/index.html) | **최적 경로 비교 지도**: 실제 도로망에서 최적 경로를 직접 찾고 상용 엔진(루토)과 비교합니다. [설명](route-finder/README.md) |

비용봇은 [orbit-receipt](https://github.com/sungahbak/orbit-receipt) 에 있습니다.

## 업데이트 지도

```
RDS → collector Lambda(10분) → S3 landing/ → processor Lambda → Firehose → S3 raw/ → Athena → CSV → 지도
```

1. **Athena 쿼리 복사**를 눌러 Athena 에서 실행하고 결과를 CSV 로 받습니다.
2. **Athena CSV 열기**로 불러옵니다. CSV 는 브라우저 안에서만 처리합니다.

차량은 실제 차가 아니라 정해진 속도로 움직이는 가상 차량입니다. 그래서 이 위치 기록은 실제 주행이나 교통 분석에 쓰지 않습니다.

## Terraform

팀 리소스(VPC, RDS, Vault 버킷)는 조회만 하고 바꾸지 않습니다.

```
cd vehicle-map/aws/terraform
terraform init
terraform plan
```

- 비밀값은 `terraform.tfvars` 에만 두고 커밋하지 않습니다. 필요한 이름은 `terraform.tfvars.example` 에 있습니다.
- state 파일에는 비밀값이 들어 있어 커밋하지 않습니다.
- 콘솔에서 먼저 만든 리소스라 `imports_*.tf` 로 연결합니다.
