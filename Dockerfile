FROM node:24-bookworm-slim
WORKDIR /app
COPY server.js ./
COPY selftest.js ./
COPY public ./public
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
EXPOSE 3000
CMD ["node", "server.js"]
