# Node 24 runs TypeScript directly, so there is no build step.
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src ./src
COPY stand-in ./stand-in
USER node
CMD ["node", "src/main.ts"]
