# Stage 1: Dependencies and Build
FROM node:20-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .

ENV NEXT_TELEMETRY_DISABLED=1

RUN npm run build

# Stage 2: Production with nginx
FROM nginx:alpine AS runner

# Copy custom nginx config
# Template: the nginx image fills in ${VARS} from the environment at start
# Empty defaults: envsubst must replace every ${VAR} in the template, or nginx
# reads the leftovers as its own (unknown) variables and won't start. Empty
# means "use the app's default" (see src/lib/app-config.ts).
ENV SHOW_SERVER_CLIPS="" SHOW_DROP_ZONE="" SHOW_FEATURE_CARDS=""
COPY nginx.conf /etc/nginx/templates/default.conf.template

# Copy static files from builder
COPY --from=builder /app/out /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
