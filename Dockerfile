FROM node:20-alpine
WORKDIR /app
COPY game.js server.js ws.js index.html ./
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
