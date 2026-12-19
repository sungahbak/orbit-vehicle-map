# ---------------------------------------------------------------------------
# Orbit 팀 레포(ORBIT-CLOUD-LABS/orbit-infrastructure)가 관리하는 리소스
# 여기서는 조회만 하고 바꾸지 않는다. RDS·S3 엔드포인트의 접근 규칙도 팀 레포에 있다.
# ---------------------------------------------------------------------------
data "aws_vpc" "orbit" {
  tags = {
    Name = "orbit-vpc"
  }
}

data "aws_subnet" "private_2a" {
  vpc_id = data.aws_vpc.orbit.id

  tags = {
    Name = "orbit-private-2a"
  }
}

data "aws_db_instance" "orbit" {
  db_instance_identifier = "orbit-vehicle-mysql"
}
