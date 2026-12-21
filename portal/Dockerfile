# syntax=docker/dockerfile:1
# SSO login portal image: Next standalone output on node alpine, run as nobody.
# Bump the digest with: docker buildx imagetools inspect node:24-alpine

FROM node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

# nobody: the portal is stateless and owns no files. Never root, and never a
# host UID (1000, 1001…) that could own files on the host.
USER 65534:65534

ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV AUTH_MODE=proxy
EXPOSE 3000

CMD ["node", "server.js"]
