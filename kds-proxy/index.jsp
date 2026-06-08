<%@ page language="java" contentType="text/html; charset=UTF-8" pageEncoding="UTF-8" session="false" %>
<%@ page import="java.io.*, java.net.*, java.util.*" %>
<%
    String targetBase = "http://127.0.0.1:8088";
    String targetHost = "127.0.0.1:8088";

    String contextPath = request.getContextPath();
    String requestURI = request.getRequestURI();
    String relativePath = requestURI.substring(contextPath.length());
    if (relativePath.length() == 0) {
        relativePath = "/";
    }

    String targetUrlStr = targetBase + relativePath;
    if (request.getQueryString() != null) {
        targetUrlStr += "?" + request.getQueryString();
    }

    HttpURLConnection conn = null;
    try {
        URL targetUrl = new URL(targetUrlStr);
        conn = (HttpURLConnection) targetUrl.openConnection();
        conn.setRequestMethod(request.getMethod());
        conn.setDoInput(true);
        conn.setUseCaches(false);
        conn.setConnectTimeout(3000);

        Enumeration<String> headerNames = request.getHeaderNames();
        while (headerNames.hasMoreElements()) {
            String headerName = headerNames.nextElement();
            if (headerName.equalsIgnoreCase("host")) {
                conn.setRequestProperty("Host", targetHost);
            } else if (!headerName.equalsIgnoreCase("connection")
                    && !headerName.equalsIgnoreCase("content-length")
                    && !headerName.equalsIgnoreCase("accept-encoding")) {
                conn.setRequestProperty(headerName, request.getHeader(headerName));
            }
        }

        String method = request.getMethod().toUpperCase();
        boolean hasBody = "POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method) || "DELETE".equals(method);
        if (hasBody) {
            conn.setDoOutput(true);
            InputStream clientIn = null;
            OutputStream targetOut = null;
            try {
                clientIn = request.getInputStream();
                targetOut = conn.getOutputStream();
                byte[] buf = new byte[8192];
                int readBytes;
                while ((readBytes = clientIn.read(buf)) != -1) {
                    targetOut.write(buf, 0, readBytes);
                }
                targetOut.flush();
            } finally {
                if (clientIn != null) {
                    try { clientIn.close(); } catch (Exception ignored) {}
                }
                if (targetOut != null) {
                    try { targetOut.close(); } catch (Exception ignored) {}
                }
            }
        }

        int responseCode = conn.getResponseCode();
        response.setStatus(responseCode);

        Map<String, List<String>> headerFields = conn.getHeaderFields();
        for (Map.Entry<String, List<String>> entry : headerFields.entrySet()) {
            String key = entry.getKey();
            if (key == null) {
                continue;
            }
            if (key.equalsIgnoreCase("Content-Length")
                    || key.equalsIgnoreCase("Transfer-Encoding")
                    || key.equalsIgnoreCase("Connection")) {
                continue;
            }
            if (key.equalsIgnoreCase("Content-Type")) {
                response.setContentType(entry.getValue().get(0));
                continue;
            }
            for (String value : entry.getValue()) {
                response.addHeader(key, value);
            }
        }

        InputStream targetIn = null;
        try {
            if (responseCode >= 400) {
                targetIn = conn.getErrorStream();
            }
            if (targetIn == null) {
                targetIn = conn.getInputStream();
            }

            if (targetIn != null) {
                String contentType = conn.getContentType();
                boolean isHtml = contentType != null && contentType.toLowerCase().contains("text/html");

                if (isHtml) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buffer = new byte[8192];
                    int len;
                    while ((len = targetIn.read(buffer)) != -1) {
                        baos.write(buffer, 0, len);
                    }
                    String htmlContent = baos.toString("UTF-8");
                    String proxyPrefix = contextPath;
                    htmlContent = htmlContent.replace("href=\"/assets/", "href=\"" + proxyPrefix + "/assets/")
                                             .replace("src=\"/assets/", "src=\"" + proxyPrefix + "/assets/")
                                             .replace("href=\"/favicon.ico", "href=\"" + proxyPrefix + "/favicon.ico")
                                             .replace("src=\"/favicon.ico", "src=\"" + proxyPrefix + "/favicon.ico")
                                             .replace("href=\"/manifest.webmanifest", "href=\"" + proxyPrefix + "/manifest.webmanifest")
                                             .replace("href=\"/pwa-icon.svg", "href=\"" + proxyPrefix + "/pwa-icon.svg")
                                             .replace("src=\"/pwa-icon.svg", "src=\"" + proxyPrefix + "/pwa-icon.svg")
                                             .replace("href=\"/apple-touch-icon.png", "href=\"" + proxyPrefix + "/apple-touch-icon.png")
                                             .replace("src=\"/apple-touch-icon.png", "src=\"" + proxyPrefix + "/apple-touch-icon.png")
                                             .replace("register('/sw.js", "register('" + proxyPrefix + "/sw.js")
                                             .replace("register(\"/sw.js", "register(\"" + proxyPrefix + "/sw.js");

                    byte[] responseBytes = htmlContent.getBytes("UTF-8");
                    out.clear();
                    out = pageContext.pushBody();
                    OutputStream clientOut = response.getOutputStream();
                    clientOut.write(responseBytes);
                    clientOut.flush();
                } else {
                    out.clear();
                    out = pageContext.pushBody();
                    OutputStream clientOut = response.getOutputStream();
                    byte[] buffer = new byte[8192];
                    int len;
                    while ((len = targetIn.read(buffer)) != -1) {
                        clientOut.write(buffer, 0, len);
                        clientOut.flush();
                    }
                }
            }
        } finally {
            if (targetIn != null) {
                try { targetIn.close(); } catch (Exception ignored) {}
            }
        }
    } catch (ConnectException e) {
        try {
            response.reset();
            response.setStatus(502);
            response.setContentType("text/plain; charset=UTF-8");
            String msg = "KDS backend is not running at " + targetBase + ". Start dx-kds.exe or node server.js first.";
            try {
                response.getWriter().write(msg);
            } catch (IllegalStateException ise) {
                response.getOutputStream().write(msg.getBytes("UTF-8"));
            }
        } catch (Exception ignored) {}
    } catch (Exception e) {
        try {
            response.reset();
            response.setStatus(500);
            response.setContentType("text/plain; charset=UTF-8");
            String msg = "kds-proxy error: " + e.getClass().getName() + ": " + e.getMessage();
            try {
                response.getWriter().write(msg);
            } catch (IllegalStateException ise) {
                response.getOutputStream().write(msg.getBytes("UTF-8"));
            }
        } catch (Exception ignored) {}
    } finally {
        if (conn != null) {
            conn.disconnect();
        }
    }
    if (true) return;
%>
