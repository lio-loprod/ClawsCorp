FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json .
RUN npm install --omit=dev
COPY server.mjs users.mjs ./
RUN mkdir -p /app/data
EXPOSE 8789
CMD ["node", "server.mjs"]
