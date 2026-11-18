FROM mcr.microsoft.com/playwright:v1.64.1-noble AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM mcr.microsoft.com/playwright:v1.64.1-noble AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    HEADLESS=true \
    PORT=8080 \
    FIREBASE_PROJECT_ID=creatorguard-2f508

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

EXPOSE 8080
CMD ["bash", "./docker-entrypoint.sh"]
