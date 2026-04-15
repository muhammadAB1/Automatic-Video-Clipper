FROM node:22-slim

WORKDIR /app

# Install ffmpeg + yt-dlp
RUN apt-get update && apt-get install -y ffmpeg python3-pip curl \
    && pip3 install --break-system-packages yt-dlp

COPY package*.json ./
RUN npm install

COPY . .

EXPOSE 3000

CMD ["node", "index.js"]
