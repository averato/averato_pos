# The Averato POS till (github.com/averato/averato_pos).   docker build -t averato-pos .
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts
COPY . ./
RUN mkdir -p /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8795 DATA_DIR=/data
EXPOSE 8795
CMD ["node", "server.mjs"]
