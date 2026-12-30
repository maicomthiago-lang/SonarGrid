#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-https://sonargrid-agent.vercel.app}"
echo "=== SonarGrid Security Validation: ${BASE_URL} ==="

echo ""
echo "[1/2] Checking HTTP security headers..."
HEADERS="$(curl -sI "${BASE_URL}/")"
for h in \
  "content-security-policy" \
  "permissions-policy" \
  "referrer-policy" \
  "strict-transport-security" \
  "x-content-type-options" \
  "x-frame-options"; do
  if echo "${HEADERS}" | grep -iq "^${h}:"; then
    echo "  OK  ${h}"
  else
    echo "  FAIL missing ${h}"
    exit 1
  fi
done

echo ""
echo "[2/2] Testing login rate limiting (expecting HTTP 429 + X-RateLimit-* headers)..."
TMP_HDR="$(mktemp)"
trap 'rm -f "${TMP_HDR}"' EXIT

GOT_429=0
for i in $(seq 1 8); do
  CODE="$(curl -s -o /dev/null -D "${TMP_HDR}" -w "%{http_code}" \
    -X POST "${BASE_URL}/api/auth/login" \
    -H "Content-Type: application/json" \
    -d '{"username":"ratelimit_probe","password":"wrong_password_probe"}')"
  RL_LIMIT="$(grep -i '^x-ratelimit-limit:' "${TMP_HDR}" | head -n1 | tr -d '\r' || true)"
  RL_REM="$(grep -i '^x-ratelimit-remaining:' "${TMP_HDR}" | head -n1 | tr -d '\r' || true)"
  RETRY="$(grep -i '^retry-after:' "${TMP_HDR}" | head -n1 | tr -d '\r' || true)"
  echo "  req #${i}: HTTP ${CODE} | ${RL_LIMIT} | ${RL_REM} | ${RETRY}"
  if [ "${CODE}" = "429" ]; then
    GOT_429=1
    if [ -z "${RL_LIMIT}" ] || [ -z "${RL_REM}" ] || [ -z "${RETRY}" ]; then
      echo "  FAIL HTTP 429 received without required rate-limit headers!"
      exit 1
    fi
    break
  fi
done

if [ "${GOT_429}" -ne 1 ]; then
  echo "  FAIL Did not receive HTTP 429 within 8 login requests!"
  exit 1
fi

echo ""
echo "ALL SECURITY CHECKS PASSED!"
