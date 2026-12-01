# syntax=docker/dockerfile:1
#
# Build from the repository root:
#   docker build -f watchtower/Dockerfile .
#
# Dockerfile.dockerignore next to this file limits the build context to the
# watchtower and the writz-lend bindings, so no relayer or bitcoin-script
# code can reach the image. Bun runs the TypeScript source directly.

FROM oven/bun:1.3.14-alpine

# The package.json references writz-lend as file:../packages/writz-lend, the
# bindings generated from the contract. WORKDIR is /app, so it resolves to
# /packages/writz-lend, which needs its own dependencies installed there.
COPY packages/writz-lend/package.json packages/writz-lend/bun.lock /packages/writz-lend/
COPY packages/writz-lend/src /packages/writz-lend/src
RUN cd /packages/writz-lend && bun install --frozen-lockfile --production

WORKDIR /app
COPY watchtower/package.json watchtower/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY watchtower/tsconfig.json ./
COPY watchtower/src ./src

# State (event cursor and open findings) lives on a volume; never run as root.
RUN mkdir -p /data && chown bun:bun /data
USER bun
ENV WATCHTOWER_STATE_PATH=/data/watchtower.sqlite
VOLUME ["/data"]
EXPOSE 8080

CMD ["bun", "src/main.ts"]
