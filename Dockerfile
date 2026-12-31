FROM oven/bun:1.3.11 AS build
WORKDIR /app
COPY package.json ./
COPY src src
COPY sdk sdk
RUN bun run build

FROM oven/bun:1.3.11
WORKDIR /app
ENV NODE_ENV=production PORT=4000 DB_PATH=/data/tether.sqlite
RUN mkdir -p /data && chown bun:bun /data && chmod 700 /data
COPY --from=build /app/dist dist
COPY public public
USER bun
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=4s CMD bun -e "if (!(await fetch('http://127.0.0.1:'+process.env.PORT+'/healthz')).ok) process.exit(1)"
CMD ["bun","dist/server.js"]
