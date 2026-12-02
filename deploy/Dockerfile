# The whole stack minus Restate (proxy, Restate services, dummy sandbox and disk services, and
# the agents they start), for running the benchmark against a Restate cluster on Kubernetes.
FROM node:25-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY docs ./docs
ENV EXTERNAL_RESTATE=1
CMD ["npm", "run", "bench:stack"]
