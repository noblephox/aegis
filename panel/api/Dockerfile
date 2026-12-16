# syntax=docker/dockerfile:1

FROM golang:1.26.12-alpine AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG TARGETOS=linux
ARG TARGETARCH=amd64
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w" -o /out/panel-api ./cmd/panel-api

FROM alpine:3.21 AS runner
RUN apk add --no-cache ca-certificates wget \
 && adduser -D -u 10001 aegis \
 && mkdir -p /data /shared \
 && chown -R 10001:10001 /data /shared

COPY --from=builder /out/panel-api /usr/local/bin/panel-api

USER 10001:10001
ENV LISTEN_ADDR=:8081 \
    DATA_DIR=/data \
    SHARED_DIR=/shared \
    CADDY_ADMIN_SOCK=/run/caddy/admin.sock \
    CADDYFILE_PATH=/etc/caddy/Caddyfile \
    CADDY_PANEL_DIR=/etc/caddy/aegis-panel

EXPOSE 8081
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8081/healthz >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/usr/local/bin/panel-api"]
