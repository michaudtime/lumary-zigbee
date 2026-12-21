ARG BUILD_FROM
FROM $BUILD_FROM

RUN pip3 install --no-cache-dir --break-system-packages "paho-mqtt>=2.0,<3.0"

WORKDIR /app
COPY lumary-designer.py /app/lumary-designer.py
COPY designer/ /app/designer/
COPY run.sh /run.sh
RUN chmod a+x /run.sh

CMD [ "/run.sh" ]
