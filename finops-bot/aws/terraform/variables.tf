variable "aws_region" {
  description = "AWS 리전"
  type        = string
  default     = "ap-northeast-2"
}

variable "finops_discord_webhook_url" {
  description = "비용 리포트를 보내는 Discord Webhook URL"
  type        = string
  sensitive   = true
}

variable "finops_vpn_primary_tunnel_ip" {
  description = "주 터널로 판정할 VPN 터널 외부 IP"
  type        = string
}

variable "vault_snapshot_bucket_name" {
  description = "최신 백업 시각을 확인할 Vault 스냅샷 버킷 (Orbit 팀 레포가 관리, 조회만 한다)"
  type        = string
  default     = "orbit-vault-snapshot-prod"
}
