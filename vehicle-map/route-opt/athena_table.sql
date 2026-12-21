-- 경로 최적화 요약 테이블. Athena 에서 한 번만 실행한다
CREATE EXTERNAL TABLE IF NOT EXISTS orbit_telemetry.route_opt_summary (
  region_code string, vehicle_type string, route_mode string,
  operation_id string, request_id string, requested_at string,
  auth_scope string, execution_mode string, payload_mb double,
  sku_tier string, shipment_count int, vehicle_count int, distance_source string,
  center_lat double, center_lng double, estimated_cost_usd double,
  duration_sec double, distance_km double, skipped_count int
)
PARTITIONED BY (dt string, engine string)
ROW FORMAT SERDE 'org.openx.data.jsonserde.JsonSerDe'
LOCATION 's3://orbit-telemetry-datalake-prod-0504/route-opt/summary/'
TBLPROPERTIES (
  'projection.enabled' = 'true',
  'projection.dt.type' = 'date',
  'projection.dt.format' = 'yyyy-MM-dd',
  'projection.dt.range' = '2026-12-01,NOW+1DAYS',
  'projection.engine.type' = 'enum',
  'projection.engine.values' = 'google_ro',
  'storage.location.template' = 's3://orbit-telemetry-datalake-prod-0504/route-opt/summary/dt=${dt}/engine=${engine}/'
);
