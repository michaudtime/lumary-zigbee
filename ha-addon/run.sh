#!/usr/bin/with-contenv bashio
set -euo pipefail

if ! bashio::services.available "mqtt"; then
  bashio::log.fatal "MQTT service is not available from Home Assistant Supervisor."
  exit 1
fi

export LUMARY_MQTT_HOST="$(bashio::services mqtt "host")"
export LUMARY_MQTT_PORT="$(bashio::services mqtt "port")"
export LUMARY_MQTT_USER="$(bashio::services mqtt "username")"
export LUMARY_MQTT_PASS="$(bashio::services mqtt "password")"
export LUMARY_Z2M_BASE="$(bashio::config 'z2m_base_topic')"

bashio::log.info "Starting Lumary Ring Designer (MQTT: ${LUMARY_MQTT_HOST}:${LUMARY_MQTT_PORT}, Z2M base: ${LUMARY_Z2M_BASE})"
exec python3 /app/lumary-designer.py --host 0.0.0.0 --port 8730 --static-dir /app/designer
