# Runbook — Node.js Observability Stack

> **On-call reference guide** for diagnosing and resolving alerts in the
> observability-stack-nodejs service.

---

## Table of Contents

1. [HighErrorRate Alert](#1-highErrorRate-alert)
2. [Failure Mode 1 — Database Unavailable](#failure-mode-1-database-unavailable)
3. [Failure Mode 2 — Memory Spike](#failure-mode-2-memory-spike)
4. [Failure Mode 3 — Crash Loop](#failure-mode-3-crash-loop)
5. [Verification Steps](#verification-steps)

---

## 1. HighErrorRate Alert

### What the Alert Means

| Field | Value |
|-------|-------|
| **Alert name** | `HighErrorRate` |
| **Severity** | `critical` |
| **Condition** | More than **2%** of HTTP requests returned a 5xx status code |
| **Window** | 1-minute rolling rate |
| **Fire delay** | 30 seconds (must be true for 30s before firing) |

**Plain English:** At least 1 in every 50 requests is failing with a server error.
This typically means the application is throwing unhandled exceptions, a downstream
dependency is unavailable, or the service is overloaded.

### PromQL Query

```promql
(
  sum(rate(http_requests_total{status=~"5.."}[1m]))
  /
  sum(rate(http_requests_total[1m]))
) > 0.02
```

**`sum()` explanation:**  
`rate()` returns a separate time series for every `(route, status)` label combination.
Dividing two multi-label vectors without `sum()` causes a Prometheus label-mismatch error.
`sum()` collapses all series into one, so the division produces a single error-rate scalar.

### Initial Diagnosis

Run these commands immediately after the alert fires:

```bash
# 1. Check if the app container is running
docker-compose ps

# 2. View the last 50 error log lines
docker logs --tail=50 observability-app

# 3. Check structured error logs
cat logs/app.log | grep '"level":"error"' | tail -20

# 4. Query current error rate in Prometheus
# Visit: http://localhost:9090/graph
# Query: sum(rate(http_requests_total{status=~"5.."}[1m])) / sum(rate(http_requests_total[1m])) * 100

# 5. Check Grafana Error % panel
# Visit: http://localhost:3001 → Node.js Observability Stack dashboard
```

### Recovery Actions

```bash
# Restart the app service
docker-compose restart app

# If the issue persists, rebuild and restart
docker-compose up -d --build app

# Full stack restart (last resort)
docker-compose down && docker-compose up -d
```

---

## Failure Mode 1: Database Unavailable

### Symptoms

- HTTP 500 errors spike suddenly on all routes that touch the database
- Log messages contain `ECONNREFUSED`, `ETIMEDOUT`, or `MongoNetworkError`
- Error rate exceeds 2% → **HighErrorRate** alert fires
- Grafana Error % panel shows sustained red line above the 2% threshold

### Diagnosis

```bash
# 1. Look for connection error messages in logs
cat logs/app.log | grep -i "econnrefused\|etimedout\|database\|mongo\|postgres" | tail -20

# 2. Test database connectivity from inside the app container
docker exec -it observability-app sh -c "nc -zv <db-host> <db-port>"

# 3. Check if the database container/service is running
docker-compose ps

# 4. Check database container logs
docker logs <db-container-name> --tail=50
```

### Recovery Steps

1. **Restart the database service:**
   ```bash
   docker-compose restart <db-service-name>
   ```

2. **Check database container health:**
   ```bash
   docker inspect <db-container-name> --format='{{.State.Health.Status}}'
   ```

3. **If database is external (cloud), check connectivity:**
   ```bash
   # Test from host machine
   nc -zv <db-host> <db-port>
   # or
   ping <db-host>
   ```

4. **Implement circuit breaker** (long-term fix): Add retry logic and a circuit breaker
   pattern so the service degrades gracefully rather than returning 500s.

5. **Verify recovery:**
   ```bash
   curl http://localhost:3000/
   # Should return {"status": "healthy", ...}
   ```

### Prevention

- Add a `/health` endpoint that actively checks database connectivity
- Configure liveness and readiness probes in Kubernetes (or healthcheck in Docker Compose)
- Use connection pooling with retry and exponential backoff

---

## Failure Mode 2: Memory Spike

### Symptoms

- Grafana **Process Memory** panel shows RSS or heap growing without bound
- Node.js process becomes slow or unresponsive (event loop blocked)
- Eventually, Node.js OOM-kills itself → container restarts → **AppDown** alert fires
- `docker stats` shows memory approaching the container limit

### Diagnosis

```bash
# 1. Check current container memory usage
docker stats observability-app --no-stream

# 2. Check heap size in Prometheus
# Query: nodejs_heap_size_used_bytes{job="nodejs-app"} / 1024 / 1024
# Visit: http://localhost:9090/graph

# 3. Check for recent crash/restart signals
docker inspect observability-app --format='{{.RestartCount}}'
docker logs observability-app --tail=50

# 4. Check OS-level memory
docker exec -it observability-app sh -c "cat /proc/meminfo | head -5"
```

### Recovery Steps

1. **Immediate mitigation — restart the app:**
   ```bash
   docker-compose restart app
   ```

2. **Capture a heap snapshot before restarting** (if time allows):
   ```bash
   # If the app is still responding, trigger a heap snapshot
   # (requires --inspect flag and v8-profiler-next package)
   docker exec -it observability-app node -e "require('v8').writeHeapSnapshot()"
   ```

3. **Investigate the code for common memory leak patterns:**
   - Unbounded caches or maps that grow indefinitely
   - Event listener accumulation (`emitter.on()` without `removeListener`)
   - Closures capturing large objects
   - Unclosed streams or database connections

4. **Set memory limits in Docker Compose** (prevents OOM from affecting the host):
   ```yaml
   # In docker-compose.yml under the app service:
   deploy:
     resources:
       limits:
         memory: 512M
   ```

5. **Monitor heap growth trend:**
   ```promql
   # Prometheus query — if this increases without bound, you have a leak
   rate(nodejs_heap_size_used_bytes{job="nodejs-app"}[5m])
   ```

### Prevention

- Profile the app with `clinic.js` or `node --inspect` + Chrome DevTools
- Add process memory alerting: alert when heap > 400 MB
- Consider running with `--max-old-space-size=512` to enforce a heap limit

---

## Failure Mode 3: Crash Loop

### Symptoms

- **AppDown** alert fires immediately (`up{job="nodejs-app"} == 0`)
- `docker-compose ps` shows the app container restarting repeatedly
- Docker `RestartCount` keeps incrementing
- Prometheus shows gaps in all metrics time series
- Grafana **Uptime** panel shows value near zero or resets repeatedly

### Diagnosis

```bash
# 1. Check container state and restart count
docker-compose ps
docker inspect observability-app --format='{{.State.Status}} | restarts: {{.RestartCount}}'

# 2. View container exit logs — the last thing the process logged before crashing
docker logs observability-app --tail=100

# 3. Check the exit code (non-zero = crash)
docker inspect observability-app --format='{{.State.ExitCode}}'

# 4. Common exit codes:
#    1   → Uncaught exception (check logs for "Error:")
#    137 → OOM killed (memory spike, see Failure Mode 2)
#    143 → SIGTERM (graceful shutdown — likely intentional)

# 5. Try to run the app manually to see the error
docker-compose run --rm app node app.js
```

### Recovery Steps

1. **Check and fix the root cause from logs:**
   - `SyntaxError` → broken code deployment, roll back
   - `EADDRINUSE` → port 3000 already in use, check for zombie processes
   - `MODULE_NOT_FOUND` → missing dependency, run `npm install`
   - `ENOMEM` → OOM, see Failure Mode 2

2. **Roll back to the last known good image:**
   ```bash
   # Tag images during deployment so you can roll back
   docker-compose down
   # Edit docker-compose.yml to use the previous image tag, then:
   docker-compose up -d
   ```

3. **Rebuild from scratch:**
   ```bash
   docker-compose down
   docker-compose build --no-cache app
   docker-compose up -d
   ```

4. **Temporarily increase restart delay** to prevent rapid crash loops:
   ```yaml
   # In docker-compose.yml:
   restart: unless-stopped
   # Change to:
   # restart: on-failure:5   # Stops after 5 consecutive failures
   ```

5. **Verify recovery:**
   ```bash
   # Watch the container start successfully
   docker-compose logs -f app

   # Confirm /metrics is responding
   curl http://localhost:3000/metrics | head -5
   ```

### Prevention

- Add CI checks that run the app and hit `/` before merging
- Use `node --abort-on-uncaught-exception` in development to catch crashes early
- Implement graceful shutdown (`process.on('SIGTERM')`) to drain in-flight requests
- Add the `AppDown` alert (already included in `alert_rules.yml`)

---

## Verification Steps

Use these steps to validate the observability stack is working correctly.

### ✅ Step 1 — Normal Traffic

```bash
# Send 50 normal requests
for i in $(seq 1 50); do curl -s http://localhost:3000/; done

# PowerShell
1..50 | ForEach-Object { Invoke-WebRequest -Uri http://localhost:3000/ -UseBasicParsing | Out-Null }
```

**Expected outcomes:**
- All return `{"status": "healthy"}`
- Grafana **Request Rate** panel shows ~N req/s
- Grafana **Error %** panel stays at 0%
- `logs/app.log` contains `"level":"info"` entries

### ✅ Step 2 — /fail Traffic

```bash
# Send 50 error requests
for i in $(seq 1 50); do curl -s http://localhost:3000/fail; done

# PowerShell
1..50 | ForEach-Object { Invoke-WebRequest -Uri http://localhost:3000/fail -UseBasicParsing -ErrorAction SilentlyContinue | Out-Null }
```

**Expected outcomes:**
- All return HTTP 500 with `{"status": "error"}`
- `logs/app.log` contains `"level":"error"` entries

### ✅ Step 3 — Dashboard Updates

1. Open http://localhost:3001 (Grafana)
2. Go to the **Node.js Observability Stack** dashboard
3. Set time range to **Last 5 minutes**
4. Verify all 4 panels show data:
   - **Request Rate** shows non-zero line
   - **Error %** shows spike corresponding to `/fail` traffic
   - **Memory** shows stable memory usage
   - **Uptime** shows time since last restart

### ✅ Step 4 — Alert Fires Within 60 Seconds

```bash
# Send sustained error traffic — this should trigger the alert
for i in $(seq 1 300); do curl -s http://localhost:3000/fail > /dev/null; sleep 0.1; done

# PowerShell
1..300 | ForEach-Object {
  Invoke-WebRequest -Uri http://localhost:3000/fail -UseBasicParsing -ErrorAction SilentlyContinue | Out-Null
  Start-Sleep -Milliseconds 100
}
```

**Check Prometheus alert status (every 5s):**
```
http://localhost:9090/alerts
```

**Timeline:**
| Time | Expected State |
|------|---------------|
| 0s | Start sending `/fail` traffic |
| ~5s | Prometheus detects error rate > 2% |
| ~30s | Alert transitions to **PENDING** |
| ~35s | Alert transitions to **FIRING** |
| ~60s | Alert visible in Alertmanager at http://localhost:9093 |

---

## Contact / Escalation

| Level | Action |
|-------|--------|
| L1 | Restart the app service: `docker-compose restart app` |
| L2 | Check logs, roll back deployment |
| L3 | Escalate to service owner — check GitHub Issues |
