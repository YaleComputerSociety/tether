FROM oven/bun:1.3.11 AS build
WORKDIR /app
COPY package.json ./
COPY src src
COPY sdk sdk
RUN bun run build

FROM oven/bun:1.3.11
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist dist
COPY public public
USER bun
CMD ["bun", "dist/server.js"]
