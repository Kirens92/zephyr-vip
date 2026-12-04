FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

# no npm dependencies: only app files are needed
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node public ./public
COPY --chown=node:node views ./views
COPY --chown=node:node lib ./lib

# SQLite database and uploaded logos live here -> mount a persistent volume on /app/data
RUN mkdir -p /app/data/uploads && chown -R node:node /app/data
VOLUME ["/app/data"]

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/state').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--no-warnings", "server.js"]
