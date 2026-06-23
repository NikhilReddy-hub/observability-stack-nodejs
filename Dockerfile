# ─────────────────────────────────────────────
#  Dockerfile — Node.js Observability App
# ─────────────────────────────────────────────
#
# Multi-stage approach is NOT used here to keep this beginner-friendly.
# For production, consider adding a build stage.

# Use the official Node.js LTS image on Alpine Linux.
# Alpine is minimal (~5 MB) which keeps the Docker image small.
FROM node:18-alpine

# Set a label so Docker knows who maintains this image
LABEL maintainer="NikhilReddy-hub"
LABEL description="Node.js service with Winston logging and Prometheus metrics"

# ── Working directory inside the container ───────────────────────
# All subsequent commands (COPY, RUN, CMD) run relative to /app
WORKDIR /app

# ── Install dependencies FIRST (Docker layer caching) ──────────
# Copying package files before source code means Docker only re-runs
# `npm install` when package.json changes, not on every code change.
COPY package*.json ./

# Install only production dependencies (skip devDependencies like nodemon)
RUN npm install --omit=dev

# ── Copy application source code ──────────────────────────────
COPY app.js .
COPY instrumentation.js .

# ── Create the logs directory inside the container ────────────
# The logs/ dir is mounted as a volume in docker-compose.yml,
# but we create it here as a safety fallback.
RUN mkdir -p logs

# ── Expose the application port ───────────────────────────────
# This is metadata only — the actual port mapping is in docker-compose.yml
EXPOSE 3000

# ── Health check ──────────────────────────────────────────────
# Docker will mark the container "unhealthy" if GET / doesn't return 200.
# Interval: every 30s | Timeout: 5s | Retries: 3
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://localhost:3000/ || exit 1

# ── Start the server ──────────────────────────────────────────
# Use node directly (not npm start) so signals (SIGTERM) propagate correctly
CMD ["node", "app.js"]
