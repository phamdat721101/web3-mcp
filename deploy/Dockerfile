# Multi-stage build used by all 3 services. Pass --build-arg SERVICE=api|portal|mcp-host.
FROM node:20-alpine AS base
WORKDIR /repo
COPY package.json package-lock.json* ./
COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY supabase ./supabase
COPY scripts ./scripts
RUN npm install --no-audit --no-fund

FROM base AS portal
RUN npm --workspace apps/portal run build
EXPOSE 3000
CMD ["npm","--workspace","apps/portal","run","start"]

FROM base AS api
EXPOSE 3001
CMD ["npm","--workspace","apps/api","run","start"]

FROM base AS mcp-host
EXPOSE 3002
CMD ["npm","--workspace","packages/mcp-host","run","start"]
