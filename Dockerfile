FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf

COPY index.html style.css tokens.css script.js sitemap.xml robots.txt /usr/share/nginx/html/
COPY work/ /usr/share/nginx/html/work/
COPY assets/ /usr/share/nginx/html/assets/
