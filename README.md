# Node.js Observability Stack

> A fully containerised observability pipeline for a Node.js/Express service.  
> Structured logging · Prometheus metrics · Grafana dashboards · Alertmanager routing

[![Docker](https://img.shields.io/badge/Docker-required-blue?logo=docker)](https://docs.docker.com/get-docker/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-green?logo=node.js)](https://nodejs.org)
[![Prometheus](https://img.shields.io/badge/Prometheus-2.47-orange?logo=prometheus)](https://prometheus.io)
[![Grafana](https://img.shields.io/badge/Grafana-10.2-yellow?logo=grafana)](https://grafana.com)

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│                  Docker Network                 │
│                                                 │
│  ┌───────────────┐   scrape every 5s            │
│  │  Node.js App  │◄──────────────────────────── │
│  │   port 3000   │                   ▼          │
│  │ Winston logs  │           ┌──────────────┐   │
│  │ prom-client   │           │  Prometheus  │   │
│  └───────────────┘           │  port 9090   │   │
│         │                    └──────┬───────┘   │
│         ▼                          │ alerts     │
│  ┌──────────────┐                  ▼            │
│  │  logs/       │         ┌──────────────────┐  │
│  │  app.log     │         │  Alertmanager    │  │
│  └──────────────┘         │  port 9093       │  │
│                            └──────────────────┘  │
│                       data         │             │
│                            ┌──────────────────┐  │
│                            │     Grafana       │  │
│                            │  port 3001        │  │
│                            └──────────────────┘  │
└─────────────────────────────────────────────────┘
```

---

## Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Docker Desktop | Latest | [docs.docker.com](https://docs.docker.com/get-docker/) |
| Docker Compose | v2+ | Included with Docker Desktop |
| Git | Any | [git-scm.com](https://git-scm.com) |

---

## Quick Start

### 1. Clone the repository

```bash
git clone https://github.com/NikhilReddy-hub/observability-stack-nodejs.git
cd observability-stack-nodejs
```

### 2. Start the entire stack

```bash
docker-compose up
```

> First run downloads images (~500 MB). Subsequent starts are fast.

To run in detached (background) mode:

```bash
docker-compose up -d
```

### 3. Verify all services are up

```bash
docker-compose ps
```

Expected output:
```
NAME                        STATUS          PORTS
observability-app           Up (healthy)    0.0.0.0:3000->3000/tcp
observability-prometheus    Up              0.0.0.0:9090->9090/tcp
observability-grafana       Up              0.0.0.0:3001->3000/tcp
observability-alertmanager  Up              0.0.0.0:9093->9093/tcp
```

---

## Service URLs

| Service | URL | Credentials |
|---------|-----|-------------|
| Node.js App | http://localhost:3000 | — |
| Prometheus | http://localhost:9090 | — |
| Grafana | http://localhost:3001 | admin / admin |
| Alertmanager | http://localhost:9093 | — |

---

## Generating Traffic

### Normal traffic (200 OK)

```bash
# Single request
curl http://localhost:3000/

# Sustained load — 100 requests, 10 per second
for i in $(seq 1 100); do curl -s http://localhost:3000/ > /dev/null; sleep 0.1; done
```

**PowerShell equivalent:**
```powershell
1..100 | ForEach-Object { Invoke-WebRequest -Uri http://localhost:3000/ -UseBasicParsing | Out-Null; Start-Sleep -Milliseconds 100 }
```

### Error traffic (500) — triggers the alert

```bash
# Single error
curl http://localhost:3000/fail

# Sustained errors — triggers HighErrorRate alert within 60 seconds
for i in $(seq 1 200); do curl -s http://localhost:3000/fail > /dev/null; sleep 0.1; done
```

**PowerShell equivalent:**
```powershell
1..200 | ForEach-Object { Invoke-WebRequest -Uri http://localhost:3000/fail -UseBasicParsing -ErrorAction SilentlyContinue | Out-Null; Start-Sleep -Milliseconds 100 }
```

### Mix of normal + error (realistic load)

```bash
# Send 80% normal, 20% error traffic
for i in $(seq 1 500); do
  if [ $((i % 5)) -eq 0 ]; then
    curl -s http://localhost:3000/fail > /dev/null
  else
    curl -s http://localhost:3000/ > /dev/null
  fi
  sleep 0.05
done
```

---

## Accessing Grafana

1. Open http://localhost:3001
2. Login with `admin` / `admin`
3. Navigate to **Dashboards → Observability → Node.js Observability Stack**
4. The dashboard auto-refreshes every **5 seconds**

### Dashboard Panels

| Panel | What it shows |
|-------|--------------|
| 📈 Request Rate | Requests/second split by 2xx vs 5xx |
| 🔴 Error Percentage | % of requests returning 5xx — alert threshold at 2% |
| 💾 Process Memory | RSS + Heap memory in MB |
| ⏱ Process Uptime | Time since last restart |

---

## Accessing Alertmanager

1. Open http://localhost:9093
2. Click **Alerts** to see currently firing alerts
3. To view the alert status in Prometheus: http://localhost:9090/alerts

### How to Trigger the HighErrorRate Alert

1. Start sending error traffic:
   ```bash
   # Linux/macOS
   for i in $(seq 1 300); do curl -s http://localhost:3000/fail > /dev/null; sleep 0.1; done

   # Windows PowerShell
   1..300 | ForEach-Object { Invoke-WebRequest -Uri http://localhost:3000/fail -UseBasicParsing -ErrorAction SilentlyContinue | Out-Null; Start-Sleep -Milliseconds 100 }
   ```
2. Wait **30 seconds** — Prometheus evaluates the rule every 5s, alert fires after 30s
3. Check Alertmanager at http://localhost:9093 — you will see **HighErrorRate** as FIRING
4. Check Prometheus alerts at http://localhost:9090/alerts

---

## Viewing Logs

Logs are written to `./logs/app.log` in NDJSON format:

```bash
# View live logs
docker logs -f observability-app

# View structured log file
cat logs/app.log

# Filter error logs only
cat logs/app.log | grep '"level":"error"'

# Pretty-print with jq (if installed)
cat logs/app.log | jq .
```

Example log entry:
```json
{
  "level": "error",
  "message": "Simulated failure triggered",
  "route": "/fail",
  "statusCode": 500,
  "service": "observability-stack",
  "timestamp": "2024-01-15T10:30:45.123Z"
}
```

---

## Stopping the Stack

```bash
# Stop containers (preserves data volumes)
docker-compose down

# Stop and remove all data (fresh start)
docker-compose down -v
```

---

## Project Structure

```
observability-stack-nodejs/
├── app.js                              # Express server with 3 routes
├── instrumentation.js                  # Winston + prom-client setup
├── package.json
├── Dockerfile                          # Node.js Alpine image
├── docker-compose.yml                  # 4-service orchestration
├── .gitignore                          # Excludes .env, node_modules, logs
├── README.md                           # This file
├── runbook.md                          # On-call response guide
├── prometheus/
│   ├── prometheus.yml                  # Scrape config (5s interval)
│   └── alert_rules.yml                 # HighErrorRate + AppDown alerts
├── alertmanager/
│   └── alertmanager.yml                # Alert routing config
├── grafana/
│   └── provisioning/
│       ├── datasources/
│       │   └── prometheus.yml          # Auto-wires Prometheus datasource
│       └── dashboards/
│           ├── dashboard.yml           # Dashboard loader config
│           └── observability.json      # 4-panel dashboard definition
└── logs/
    └── .gitkeep                        # Tracks directory; logs excluded from git
```

---

## PromQL Query Explained

The `HighErrorRate` alert uses:

```promql
(
  sum(rate(http_requests_total{status=~"5.."}[1m]))
  /
  sum(rate(http_requests_total[1m]))
) > 0.02
```

**Why `sum()`?**  
`rate()` returns one time series per unique label combination (`route × status`).
Dividing two multi-dimensional vectors directly causes a Prometheus label-mismatch error.
`sum()` collapses all series into a single scalar, making the division valid and giving us
the overall error rate across ALL routes.

---

## License

MIT — see [LICENSE](LICENSE)
