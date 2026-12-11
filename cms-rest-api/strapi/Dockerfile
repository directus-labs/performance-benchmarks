FROM node:26-trixie
WORKDIR /app
ENV NODE_ENV=production
ENV STRAPI_TELEMETRY_DISABLED=true
COPY package.json ./
RUN npm install --legacy-peer-deps
COPY config ./config
COPY src ./src
COPY public ./public
RUN npm run build
EXPOSE 1337
CMD ["node", "node_modules/.bin/strapi", "start"]
