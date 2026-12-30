FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY . .
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production QUILLHOUSE_HOST=0.0.0.0 QUILLHOUSE_DATA=/data
WORKDIR /app
COPY --from=build /src/package.json /src/LICENSE /src/THIRD-PARTY-LICENSES.txt ./
COPY --from=build /src/dist ./dist
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4600
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:4600/healthz || exit 1
CMD ["node", "dist/quillhouse.js"]
