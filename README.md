# Orbit 차량지도 · 비용봇

차량 OTA 팀 프로젝트 [Orbit](https://github.com/ORBIT-CLOUD-LABS)의 AWS 데이터로 만든 개인 작업입니다.

| 폴더 | 내용 |
|---|---|
| `vehicle-map/` | 가상 차량의 위치와 업데이트 결과를 모아 지도에서 보는 기능 |
| `finops-bot/` | AWS 비용과 인프라 상태를 Discord 로 알리는 봇 |

## 차량지도

차량이 서울에서 부산으로 이동할 때 가까운 다운로드 서버(Edge)가 제때 배정되는지, 어느 지역에서 업데이트가 실패하는지 봅니다.

```
RDS → collector Lambda(10분) → S3 landing/ → processor Lambda → Firehose → S3 raw/ → Athena → CSV → 지도
```

1. `vehicle-map/orbit-route-map-v2.html` 을 브라우저로 엽니다. 처음에는 예시 데이터가 보입니다.
2. **Athena 쿼리 복사**를 눌러 Athena 에서 실행하고 결과를 CSV 로 받습니다.
3. **Athena CSV 열기**로 불러옵니다. CSV 는 브라우저 안에서만 처리합니다.

## 비용봇

어제 사용량, 이번 달 누적, 현재 지출 속도, VPN 터널과 Vault 백업 상태를 Discord 로 보냅니다.

## Terraform

두 폴더와 팀 레포는 state 를 각각 따로 씁니다. 팀 리소스(VPC, RDS, Vault 버킷)는 조회만 하고 바꾸지 않습니다.

```
cd vehicle-map/aws/terraform   # 또는 finops-bot/aws/terraform
terraform init
terraform plan
```

- 비밀값은 `terraform.tfvars` 에만 두고 커밋하지 않습니다. 필요한 이름은 `terraform.tfvars.example` 에 있습니다.
- state 파일에는 비밀값이 들어 있어 커밋하지 않습니다.
- 콘솔에서 먼저 만든 리소스라 `imports_*.tf` 로 연결합니다.
