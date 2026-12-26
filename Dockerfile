FROM node:22.23.5-alpine
WORKDIR /opt/bgpalerter

COPY . .

RUN npm ci --no-audit --prefer-offline \
  && npm run compile

FROM node:22.23.5-alpine
WORKDIR /opt/bgpalerter
COPY --from=0 /opt/bgpalerter/dist/ /opt/bgpalerter/
COPY docker-entrypoint.sh /usr/local/bin/bgpalerter-entrypoint.sh
# The code is already compiled and babel-node is not installed here
RUN apk add --no-cache tzdata \
  && npm pkg set scripts.serve="node index.js" \
  && npm ci --omit dev --no-audit --prefer-offline

ENTRYPOINT ["bgpalerter-entrypoint.sh"]
CMD ["node", "index.js"]
