# Usamos una base ligera de Linux con Node.js
FROM node:18-slim

# 1. Instalar dependencias del sistema
# Agregamos python-is-python3 para solucionar el error de "binary not found"
RUN apt-get update && \
    apt-get install -y \
    ffmpeg \
    python3 \
    python3-pip \
    python-is-python3 \
    curl && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# 2. Descargar e instalar yt-dlp globalmente
RUN curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && \
    chmod a+rx /usr/local/bin/yt-dlp

# 3. Preparar la carpeta de la aplicación
WORKDIR /app

# 4. Instalar dependencias de Node.js
# Copiamos solo los archivos de paquetes primero para aprovechar la caché de Docker
COPY package*.json ./
RUN npm install --omit=dev

# 5. Copiar el resto del código
COPY . .

# 6. Configuración de ejecución
# Render usa la variable de entorno PORT, la cual ya manejamos en server.js
EXPOSE 5000

CMD [ "node", "server.js" ]
