FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY views ./views
COPY public ./public
COPY scripts ./scripts
COPY migrations ./migrations

RUN mkdir -p public/uploads && chown -R node:node /app
USER node

EXPOSE 3000
CMD ["sh", "-c", "npm run db:migrate && node src/server.js"]