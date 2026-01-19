# Usamos una base ligera de Linux con Node.js
FROM node:18-slim

# 1. Instalar FFmpeg, Python (para yt-dlp) y herramientas básicas
RUN apt-get update && \
    apt-get install -y ffmpeg python3 python3-pip curl && \
    apt-get clean

# 2. Descargar e instalar yt-dlp (la versión más nueva)
RUN curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
RUN chmod a+rx /usr/local/bin/yt-dlp

# 3. Crear carpeta de la app
WORKDIR /app

# 4. Copiar archivos del proyecto
COPY package*.json ./
RUN npm install

# Copiamos todo lo demás (server.js, carpeta public, etc)
COPY . .

# 5. Render nos da el puerto en la variable PORT, la exponemos
EXPOSE 10000

# 6. Comando de arranque
CMD [ "node", "server.js" ]