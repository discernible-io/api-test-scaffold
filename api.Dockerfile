# Node 20 has no CVE-2026-111497 fix. 22.23.4 is the fixed 22.x line.
FROM node:24-alpine@sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70

# Install tini for Alpine
ENV TINI_VERSION v0.19.0
ADD https://github.com/krallin/tini/releases/download/${TINI_VERSION}/tini-static /tini
RUN chmod +x /tini

WORKDIR /app

# Copy package files first
COPY package*.json ./

# Install dependencies with extra error handling
RUN npm ci --omit=dev \
    && npm cache clean --force \
    && rm -rf /root/.npm/_cacache

# Copy application files
COPY . .

# Create necessary directories for data and logs
RUN mkdir -p /app/data /app/logs

# Create non-root user for better security (Alpine syntax)
RUN adduser -D -H -s /sbin/nologin nodeuser && \
    chown -R nodeuser:nodeuser /app

USER nodeuser

EXPOSE 8080

ENTRYPOINT ["/tini", "--"]

# Fix the path to point to src/app.js
CMD ["node", "src/app.js"]