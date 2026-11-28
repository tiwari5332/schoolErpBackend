const fs = require('fs');
const path = require('path');

const contract = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../api-contract.json'), 'utf8'));

let md = `# EduTrio School ERP — API Contract Specification

> **Version:** 1.0.0  
> **Total Modules:** ${contract.modules.length}  
> **Total Endpoints:** ${contract.modules.reduce((sum, m) => sum + m.endpoints.length, 0)}  
> **Protocol:** HTTPS / JSON REST  
> **Base URL Prefix:** \`/api/v1\`  
> **Authentication:** Bearer JWT (\`Authorization: Bearer <token>\`)  

---

## 1. Architectural Standards & Envelopes

### 1.1 Global Headers
| Header | Description | Required | Example |
|---|---|---|---|
| \`Authorization\` | Bearer access token | Yes (for protected endpoints) | \`Bearer eyJhbGci...\` |
| \`Content-Type\` | Payload MIME type | Yes (for POST/PUT/PATCH) | \`application/json\` |
| \`Accept\` | Response MIME type | Recommended | \`application/json\` |
| \`x-tenant-slug\` | School identifier slug | Recommended | \`apex-global\` |
| \`X-Session-Id\` | Selected academic session | Optional | \`ses_2026_27\` |
| \`X-Request-Id\` | Client trace ID | Optional | \`req_01m78...\` |

### 1.2 Response Envelope Format

All API responses follow a uniform envelope format:

#### Success Envelope (\`200 OK\`, \`201 Created\`):
\`\`\`json
{
  "success": true,
  "data": { ... },
  "meta": { "page": 1, "pageSize": 20, "total": 100 },
  "requestId": "req_01m78..."
}
\`\`\`

#### Error Envelope (\`400\`, \`401\`, \`403\`, \`404\`, \`409\`, \`422\`, \`500\`):
\`\`\`json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request parameters",
    "details": [
      { "field": "email", "message": "Email is required" }
    ]
  },
  "requestId": "req_01m78..."
}
\`\`\`

---

## 2. Global Error Codes
${contract.errorCodes ? contract.errorCodes.map(c => `- \`${c}\``).join('\n') : ''}

---

## 3. Module & Endpoint Directory

`;

contract.modules.forEach((mod, idx) => {
  md += `### ${idx + 1}. ${mod.name} (${mod.endpoints.length} Endpoints)\n\n`;
  md += `| ID | Method | Path | Permission / Auth | Summary |\n`;
  md += `|---|---|---|---|---|\n`;

  mod.endpoints.forEach((ep) => {
    const authText = ep.auth === false ? 'Public' : (ep.permission ? `\`${ep.permission}\`` : 'Authenticated');
    md += `| \`${ep.id}\` | **${ep.method}** | \`${ep.path}\` | ${authText} | ${ep.summary || ''} |\n`;
  });

  md += `\n#### Detailed Specifications:\n\n`;

  mod.endpoints.forEach((ep) => {
    md += `##### \`${ep.method} ${ep.path}\` — ${ep.summary || ep.id}\n`;
    md += `- **Endpoint ID:** \`${ep.id}\`\n`;
    md += `- **Auth Required:** ${ep.auth === false ? 'No' : 'Yes'}\n`;
    if (ep.permission) {
      md += `- **Permission:** \`${ep.permission}\`\n`;
    }
    if (ep.request) {
      if (ep.request.params) {
        md += `- **URL Params:** \`${JSON.stringify(ep.request.params)}\`\n`;
      }
      if (ep.request.query) {
        md += `- **Query Params:** \`${JSON.stringify(ep.request.query)}\`\n`;
      }
      if (ep.request.body) {
        md += `- **Request Body:**\n\`\`\`json\n${JSON.stringify(ep.request.body, null, 2)}\n\`\`\`\n`;
      }
    }
    if (ep.response) {
      md += `- **Response Status:** \`${ep.response.status}\`\n`;
      if (ep.response.data) {
        md += `- **Response Data Sample:**\n\`\`\`json\n${JSON.stringify(ep.response.data, null, 2)}\n\`\`\`\n`;
      }
    }
    if (ep.errors && ep.errors.length) {
      md += `- **Possible Error Codes:** ${ep.errors.map(e => `\`${e}\``).join(', ')}\n`;
    }
    md += `\n`;
  });

  md += `---\n\n`;
});

const outPath = path.resolve(__dirname, '../docs/API_CONTRACT_SPECIFICATION.md');
fs.writeFileSync(outPath, md, 'utf8');
console.log('Successfully wrote', outPath, 'Bytes:', md.length);

