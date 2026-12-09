web: uvicorn hunter.app:app --host 0.0.0.0 --port ${PORT:-8080} --proxy-headers --forwarded-allow-ips='*' --timeout-graceful-shutdown 20
trader: uvicorn trader.app:app --host 0.0.0.0 --port ${PORT:-8081} --proxy-headers --forwarded-allow-ips='*' --timeout-graceful-shutdown 20
