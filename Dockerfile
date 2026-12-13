FROM node:22-alpine

RUN apk add --no-cache tzdata

ENV TZ=Asia/Shanghai \
    NODE_ENV=production

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

COPY src ./src

RUN mkdir -p /app/data

CMD ["node", "src/cli.mjs", "--daemon"]
