'use strict';

/**
 * API Studio 代码生成（v4.3.0）。
 *
 * 纯字符串拼接：不发起任何网络请求，也不读写文件。
 * 渲染层禁止出现 http(s):// 字面量，因此所有代码片段都在主进程生成。
 */

/** 支持的语言清单（顺序即界面下拉顺序）。 */
const LANGUAGES = Object.freeze([
  { id: 'curl', label: 'cURL' },
  { id: 'javascript-fetch', label: 'JavaScript · fetch' },
  { id: 'node-axios', label: 'Node.js · axios' },
  { id: 'python-requests', label: 'Python · requests' },
  { id: 'java-httpclient', label: 'Java · HttpClient' },
  { id: 'go', label: 'Go · net/http' },
  { id: 'csharp', label: 'C# · HttpClient' },
  { id: 'php-curl', label: 'PHP · cURL' },
  { id: 'ruby', label: 'Ruby · Net::HTTP' },
  { id: 'http-raw', label: '原始 HTTP' }
]);

/** shell 单引号转义。 */
function shellQuote(text) {
  return `'${String(text == null ? '' : text).replace(/'/g, `'\\''`)}'`;
}

/** 取启用的请求头。 */
function enabledHeaders(request) {
  return (Array.isArray(request.headers) ? request.headers : [])
    .filter((h) => h && h.enabled !== false && String(h.key || '').trim())
    .map((h) => ({ key: String(h.key).trim(), value: String(h.value == null ? '' : h.value) }));
}

/** 归一化请求体描述。 */
function describeBody(request) {
  const mode = String(request.bodyMode || 'none');
  if (mode === 'none') return { mode, text: '', fields: [] };
  if (mode === 'form') {
    const fields = (Array.isArray(request.form) ? request.form : [])
      .filter((f) => f && f.enabled !== false && String(f.key || '').trim())
      .map((f) => ({
        key: String(f.key).trim(),
        value: f.type === 'file' ? '' : String(f.value == null ? '' : f.value),
        type: f.type === 'file' ? 'file' : 'text',
        filename: String(f.filename || 'file')
      }));
    return { mode, text: '', fields };
  }
  if (mode === 'graphql') {
    const gql = request.graphql && typeof request.graphql === 'object' ? request.graphql : {};
    let variables = {};
    const raw = String(gql.variables || '').trim();
    if (raw) { try { variables = JSON.parse(raw); } catch { variables = {}; } }
    return { mode, text: JSON.stringify({ query: String(gql.query || ''), variables }, null, 2), fields: [] };
  }
  if (mode === 'binary') {
    const bin = request.binary && typeof request.binary === 'object' ? request.binary : {};
    return { mode, text: '', fields: [], filename: String(bin.filename || 'file.bin') };
  }
  return { mode, text: String(request.body == null ? '' : request.body), fields: [] };
}

/** 是否应带 Content-Type（用户没写时按模式补）。 */
function contentType(request, body) {
  const headers = enabledHeaders(request);
  if (headers.some((h) => h.key.toLowerCase() === 'content-type')) return '';
  if (body.mode === 'json' || body.mode === 'graphql') return 'application/json';
  if (body.mode === 'urlencoded') return 'application/x-www-form-urlencoded';
  if (body.mode === 'form') return 'multipart/form-data';
  if (body.mode === 'binary') return 'application/octet-stream';
  return '';
}

/** 生成 cURL。 */
function toCurl(request, body) {
  const lines = [`curl -X ${request.method} ${shellQuote(request.url)}`];
  for (const h of enabledHeaders(request)) lines.push(`  -H ${shellQuote(`${h.key}: ${h.value}`)}`);
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') lines.push(`  -H ${shellQuote(`Content-Type: ${ct}`)}`);
  if (body.mode === 'form') {
    for (const field of body.fields) {
      lines.push(field.type === 'file'
        ? `  -F ${shellQuote(`${field.key}=@${field.filename}`)}`
        : `  -F ${shellQuote(`${field.key}=${field.value}`)}`);
    }
  } else if (body.mode === 'binary') {
    lines.push(`  --data-binary ${shellQuote(`@${body.filename}`)}`);
  } else if (body.text) {
    lines.push(`  --data-raw ${shellQuote(body.text)}`);
  }
  return lines.join(' \\\n');
}

/** 生成 JavaScript fetch。 */
function toJsFetch(request, body) {
  const headers = enabledHeaders(request);
  const ct = contentType(request, body);
  const headerObj = {};
  for (const h of headers) headerObj[h.key] = h.value;
  if (ct && body.mode !== 'form') headerObj['Content-Type'] = ct;
  const parts = [`const response = await fetch(${JSON.stringify(request.url)}, {`, `  method: ${JSON.stringify(request.method)},`];
  if (Object.keys(headerObj).length) parts.push(`  headers: ${JSON.stringify(headerObj, null, 2).replace(/\n/g, '\n  ')},`);
  if (body.mode === 'form') {
    parts.push('  body: (() => {');
    parts.push('    const form = new FormData();');
    for (const field of body.fields) {
      parts.push(field.type === 'file'
        ? `    form.append(${JSON.stringify(field.key)}, fileInput.files[0]);`
        : `    form.append(${JSON.stringify(field.key)}, ${JSON.stringify(field.value)});`);
    }
    parts.push('    return form;');
    parts.push('  })()');
  } else if (body.mode === 'binary') {
    parts.push(`  body: fileInput.files[0] // ${body.filename}`);
  } else if (body.text) {
    parts.push(`  body: ${JSON.stringify(body.text)}`);
  }
  parts.push('});');
  parts.push('');
  parts.push('const text = await response.text();');
  parts.push('console.log(response.status, text);');
  return parts.join('\n');
}

/** 生成 Node axios。 */
function toAxios(request, body) {
  const headers = {};
  for (const h of enabledHeaders(request)) headers[h.key] = h.value;
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') headers['Content-Type'] = ct;
  const config = {
    method: request.method.toLowerCase(),
    url: request.url,
    headers
  };
  if (body.mode === 'form') {
    config.data = {};
    for (const field of body.fields) config.data[field.key] = field.type === 'file' ? `fs.createReadStream(${JSON.stringify(field.filename)})` : field.value;
  } else if (body.text) {
    try { config.data = JSON.parse(body.text); } catch { config.data = body.text; }
  }
  const json = JSON.stringify(config, null, 2);
  return [
    "const axios = require('axios');",
    '',
    `const response = await axios(${json});`,
    'console.log(response.status, response.data);'
  ].join('\n');
}

/** 生成 Python requests。 */
function toPython(request, body) {
  const headers = {};
  for (const h of enabledHeaders(request)) headers[h.key] = h.value;
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') headers['Content-Type'] = ct;
  const lines = ['import requests', '', `url = ${JSON.stringify(request.url)}`];
  if (Object.keys(headers).length) lines.push(`headers = ${JSON.stringify(headers, null, 4).replace(/"/g, "'")}`);
  if (body.mode === 'form') {
    lines.push('files = {');
    for (const field of body.fields) {
      lines.push(field.type === 'file'
        ? `    ${JSON.stringify(field.key).replace(/"/g, "'")}: open(${JSON.stringify(field.filename).replace(/"/g, "'")}, 'rb'),`
        : `    ${JSON.stringify(field.key).replace(/"/g, "'")}: (None, ${JSON.stringify(field.value).replace(/"/g, "'")}),`);
    }
    lines.push('}');
    lines.push(`response = requests.request(${JSON.stringify(request.method).replace(/"/g, "'")}, url, headers=headers, files=files)`);
  } else if (body.mode === 'json' || body.mode === 'graphql') {
    lines.push(`payload = ${body.text || '{}'}`);
    lines.push(`response = requests.request(${JSON.stringify(request.method).replace(/"/g, "'")}, url, headers=headers, json=payload)`);
  } else if (body.text) {
    lines.push(`payload = ${JSON.stringify(body.text).replace(/"/g, "'")}`);
    lines.push(`response = requests.request(${JSON.stringify(request.method).replace(/"/g, "'")}, url, headers=headers, data=payload)`);
  } else {
    lines.push(`response = requests.request(${JSON.stringify(request.method).replace(/"/g, "'")}, url, headers=headers)`);
  }
  lines.push('', 'print(response.status_code)');
  lines.push('print(response.text)');
  return lines.join('\n');
}

/** 生成 Java HttpClient。 */
function toJava(request, body) {
  const lines = [
    'import java.net.URI;',
    'import java.net.http.HttpClient;',
    'import java.net.http.HttpRequest;',
    'import java.net.http.HttpResponse;',
    '',
    'HttpClient client = HttpClient.newHttpClient();',
    'HttpRequest request = HttpRequest.newBuilder()',
    `    .uri(URI.create(${JSON.stringify(request.url)}))`
  ];
  for (const h of enabledHeaders(request)) lines.push(`    .header(${JSON.stringify(h.key)}, ${JSON.stringify(h.value)})`);
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') lines.push(`    .header("Content-Type", ${JSON.stringify(ct)})`);
  if (body.text) {
    lines.push(`    .method(${JSON.stringify(request.method)}, HttpRequest.BodyPublishers.ofString(${JSON.stringify(body.text)}))`);
  } else if (['GET', 'DELETE'].includes(request.method)) {
    lines.push(`    .method(${JSON.stringify(request.method)}, HttpRequest.BodyPublishers.noBody())`);
  } else {
    lines.push(`    .method(${JSON.stringify(request.method)}, HttpRequest.BodyPublishers.noBody())`);
  }
  lines.push('    .build();');
  lines.push('');
  lines.push('HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());');
  lines.push('System.out.println(response.statusCode());');
  lines.push('System.out.println(response.body());');
  return lines.join('\n');
}

/** 生成 Go。 */
function toGo(request, body) {
  const lines = [
    'package main',
    '',
    'import (',
    '\t"fmt"',
    '\t"io"',
    '\t"net/http"',
    '\t"strings"',
    ')',
    '',
    'func main() {',
    `\turl := ${JSON.stringify(request.url)}`
  ];
  if (body.text) {
    lines.push(`\tpayload := strings.NewReader(${JSON.stringify(body.text)})`);
    lines.push(`\treq, _ := http.NewRequest(${JSON.stringify(request.method)}, url, payload)`);
  } else {
    lines.push(`\treq, _ := http.NewRequest(${JSON.stringify(request.method)}, url, nil)`);
  }
  for (const h of enabledHeaders(request)) lines.push(`\treq.Header.Add(${JSON.stringify(h.key)}, ${JSON.stringify(h.value)})`);
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') lines.push(`\treq.Header.Add("Content-Type", ${JSON.stringify(ct)})`);
  lines.push('', '\tres, err := http.DefaultClient.Do(req)', '\tif err != nil {', '\t\tpanic(err)', '\t}', '\tdefer res.Body.Close()', '',
    '\tbody, _ := io.ReadAll(res.Body)', '\tfmt.Println(res.Status)', '\tfmt.Println(string(body))', '}');
  return lines.join('\n');
}

/** 生成 C#。 */
function toCSharp(request, body) {
  const lines = [
    'using System;',
    'using System.Net.Http;',
    'using System.Text;',
    'using System.Threading.Tasks;',
    '',
    'class Program {',
    '  static async Task Main() {',
    '    using var client = new HttpClient();',
    `    var request = new HttpRequestMessage(new HttpMethod(${JSON.stringify(request.method)}), ${JSON.stringify(request.url)});`
  ];
  for (const h of enabledHeaders(request)) lines.push(`    request.Headers.TryAddWithoutValidation(${JSON.stringify(h.key)}, ${JSON.stringify(h.value)});`);
  const ct = contentType(request, body);
  if (body.text) {
    lines.push(`    request.Content = new StringContent(${JSON.stringify(body.text)}, Encoding.UTF8, ${JSON.stringify(ct || 'text/plain')});`);
  }
  lines.push('    var response = await client.SendAsync(request);');
  lines.push('    Console.WriteLine((int)response.StatusCode);');
  lines.push('    Console.WriteLine(await response.Content.ReadAsStringAsync());');
  lines.push('  }');
  lines.push('}');
  return lines.join('\n');
}

/** 生成 PHP cURL。 */
function toPhp(request, body) {
  const headers = [];
  for (const h of enabledHeaders(request)) headers.push(`${h.key}: ${h.value}`);
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') headers.push(`Content-Type: ${ct}`);
  const lines = ['<?php', '$ch = curl_init();', 'curl_setopt_array($ch, [', `    CURLOPT_URL => ${JSON.stringify(request.url)},`,
    `    CURLOPT_CUSTOMREQUEST => ${JSON.stringify(request.method)},`, '    CURLOPT_RETURNTRANSFER => true,'];
  if (headers.length) {
    lines.push('    CURLOPT_HTTPHEADER => [');
    for (const h of headers) lines.push(`        ${JSON.stringify(h)},`);
    lines.push('    ],');
  }
  if (body.mode === 'form') {
    lines.push('    CURLOPT_POSTFIELDS => [');
    for (const field of body.fields) {
      lines.push(field.type === 'file'
        ? `        ${JSON.stringify(field.key)} => new CURLFile(${JSON.stringify(field.filename)}),`
        : `        ${JSON.stringify(field.key)} => ${JSON.stringify(field.value)},`);
    }
    lines.push('    ],');
  } else if (body.text) {
    lines.push(`    CURLOPT_POSTFIELDS => ${JSON.stringify(body.text)},`);
  }
  lines.push(']);', '$response = curl_exec($ch);', 'curl_close($ch);', 'echo $response;');
  return lines.join('\n');
}

/** 生成 Ruby。 */
function toRuby(request, body) {
  const lines = ["require 'net/http'", "require 'uri'", '', `uri = URI(${JSON.stringify(request.url)})`,
    `request = Net::HTTP::${request.method.charAt(0) + request.method.slice(1).toLowerCase()}.new(uri)`];
  for (const h of enabledHeaders(request)) lines.push(`request[${JSON.stringify(h.key)}] = ${JSON.stringify(h.value)}`);
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') lines.push(`request['Content-Type'] = ${JSON.stringify(ct)}`);
  if (body.text) lines.push(`request.body = ${JSON.stringify(body.text)}`);
  lines.push('', 'response = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == "https") do |http|',
    '  http.request(request)', 'end', '', 'puts response.code', 'puts response.body');
  return lines.join('\n');
}

/** 生成原始 HTTP 报文。 */
function toRawHttp(request, body) {
  let target = request.url;
  let host = '';
  try {
    const parsed = new URL(request.url);
    host = parsed.host;
    target = `${parsed.pathname || '/'}${parsed.search || ''}`;
  } catch { /* 保留原样 */ }
  const lines = [`${request.method} ${target} HTTP/1.1`];
  if (host) lines.push(`Host: ${host}`);
  for (const h of enabledHeaders(request)) lines.push(`${h.key}: ${h.value}`);
  const ct = contentType(request, body);
  if (ct && body.mode !== 'form') lines.push(`Content-Type: ${ct}`);
  if (body.text) {
    lines.push(`Content-Length: ${Buffer.byteLength(body.text, 'utf8')}`);
    lines.push('', body.text);
  } else {
    lines.push('');
  }
  return lines.join('\n');
}

const GENERATORS = {
  curl: toCurl,
  'javascript-fetch': toJsFetch,
  'node-axios': toAxios,
  'python-requests': toPython,
  'java-httpclient': toJava,
  go: toGo,
  csharp: toCSharp,
  'php-curl': toPhp,
  ruby: toRuby,
  'http-raw': toRawHttp
};

/**
 * 生成代码片段。
 * @param {string} lang 语言 id
 * @param {object} request 请求配置
 * @returns {object} {ok, lang, label, code} 或 {ok:false, error}
 */
function generate(lang, request) {
  const id = String(lang || 'curl');
  const generator = GENERATORS[id];
  if (!generator) {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: `不支持的语言：${id}` } };
  }
  const req = request && typeof request === 'object' ? request : {};
  const normalized = {
    method: String(req.method || 'GET').toUpperCase(),
    url: String(req.url || ''),
    headers: Array.isArray(req.headers) ? req.headers : [],
    bodyMode: req.bodyMode,
    body: req.body,
    form: req.form,
    graphql: req.graphql,
    binary: req.binary
  };
  if (!normalized.url) {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '缺少请求地址' } };
  }
  const body = describeBody(normalized);
  const label = (LANGUAGES.find((item) => item.id === id) || { label: id }).label;
  return { ok: true, lang: id, label, code: generator(normalized, body) };
}

module.exports = { generate, LANGUAGES, describeBody, contentType, shellQuote };
