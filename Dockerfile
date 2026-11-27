FROM node:24-bookworm-slim AS build

WORKDIR /workspace

# Install from the monorepo root so the API's local workspace dependencies resolve.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN npm ci

COPY . .
RUN npm run build --workspace=@twohearts/api

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /app

# The API uses these local packages at runtime through file: workspace dependencies.
COPY apps/api/package.json ./apps/api/package.json
COPY packages/config ./packages/config
COPY packages/contracts ./packages/contracts

WORKDIR /app/apps/api
RUN npm install --omit=dev --workspaces=false

COPY --from=build /workspace/apps/api/dist ./dist

EXPOSE 8080
CMD ["node", "dist/apps/api/src/main.js"]
