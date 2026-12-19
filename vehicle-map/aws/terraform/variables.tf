variable "aws_region" {
  description = "AWS 리전"
  type        = string
  default     = "ap-northeast-2"
}

variable "telemetry_db_password" {
  description = "collector 가 쓰는 RDS 읽기 전용 계정(telemetry_ro) 비밀번호"
  type        = string
  sensitive   = true
}
