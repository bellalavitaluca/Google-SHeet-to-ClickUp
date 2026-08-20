# Build in one stage, ship the compiled output plus production deps only.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# The migration runner reads .sql files at runtime, and tsc does not copy them.
RUN cp -r src/store/migrations dist/store/migrations

FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist

# Cloud Run sets PORT; the app reads it from the environment.
EXPOSE 8080
USER node
CMD ["node", "dist/index.js"]
