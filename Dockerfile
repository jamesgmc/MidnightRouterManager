FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY backend/src ./backend/src
COPY frontend ./frontend
USER node
ENV HOST=0.0.0.0 PORT=3020
EXPOSE 3020
CMD ["node", "backend/src/index.js"]
