FROM node:26-trixie
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json ./
RUN npm install --legacy-peer-deps
COPY next.config.mjs tsconfig.json ./
COPY src ./src
RUN npm run build
EXPOSE 4003
CMD ["node", "node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "4003"]
