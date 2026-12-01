import fs from "node:fs";
import path from "node:path";
import Ajv2020, { type ErrorObject } from "ajv/dist/2020";
import { parse } from "yaml";
import { expect, type APIResponse } from "@playwright/test";

/**
 * Validates API responses against openapi.yaml.
 *
 * The whole document is registered with Ajv under the id "openapi", so a response
 * schema is compiled as { $ref: "openapi#/paths/..." } and every internal $ref
 * resolves against the real spec. Nothing is copied by hand, so the tests can't
 * drift from the contract.
 */

type Method = "get" | "post";

interface OpenApiDoc {
  paths: Record<string, Partial<Record<Method, Operation>>>;
  components: { responses: Record<string, ResponseObject> };
}
interface Operation {
  operationId: string;
  responses: Record<string, ResponseObject | { $ref: string }>;
}
interface ResponseObject {
  content?: Record<string, { schema: unknown }>;
}

export const spec = parse(fs.readFileSync(path.join(__dirname, "..", "..", "openapi.yaml"), "utf8")) as OpenApiDoc;

// strict: false because an OpenAPI document holds keywords Ajv doesn't know (paths, info, summary…).
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(spec, "openapi");

const pointer = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

/** Every (operation, status) pair the tests have checked, for the coverage test. */
export const covered = new Set<string>();

/** All documented (operationId, status) pairs. */
export function documentedResponses(): string[] {
  const out: string[] = [];
  for (const ops of Object.values(spec.paths)) {
    for (const op of Object.values(ops)) {
      for (const status of Object.keys(op!.responses)) out.push(`${op!.operationId} ${status}`);
    }
  }
  return out.sort();
}

function findOperation(method: Method, template: string): Operation {
  const op = spec.paths[template]?.[method];
  if (!op) throw new Error(`${method.toUpperCase()} ${template} is not in openapi.yaml`);
  return op;
}

/** The JSON schema ref for one documented response, following a components/responses $ref. */
function responseSchemaRef(method: Method, template: string, status: number): string {
  const op = findOperation(method, template);
  let resp = op.responses[String(status)];
  let base = `openapi#/paths/${pointer(template)}/${method}/responses/${status}`;
  if (!resp) {
    throw new Error(`${op.operationId}: status ${status} is not documented (documented: ${Object.keys(op.responses).join(", ")})`);
  }
  if ("$ref" in resp) {
    const name = resp.$ref.split("/").pop()!;
    base = `openapi#/components/responses/${name}`;
    resp = spec.components.responses[name];
  }
  if (!resp.content?.["application/json"]) throw new Error(`${op.operationId} ${status} has no JSON body in the spec`);
  return `${base}/content/application~1json/schema`;
}

const validators = new Map<string, ReturnType<typeof ajv.compile>>();

function format(errors: ErrorObject[] | null | undefined) {
  return (errors || []).map((e) => `  ${e.instancePath || "(root)"} ${e.message}${e.params ? " " + JSON.stringify(e.params) : ""}`).join("\n");
}

/**
 * Asserts the response has the expected status, a JSON body, and that the body
 * matches the schema documented for that status. Returns the parsed body.
 */
export async function expectMatchesSpec<T = unknown>(
  response: APIResponse,
  method: Method,
  template: string,
  status: number
): Promise<T> {
  const op = findOperation(method, template);
  expect(response.status(), `${op.operationId}: ${await response.text()}`).toBe(status);
  expect(response.headers()["content-type"]).toContain("application/json");
  const body = await response.json();

  const ref = responseSchemaRef(method, template, status);
  let validate = validators.get(ref);
  if (!validate) {
    validate = ajv.compile({ $ref: ref });
    validators.set(ref, validate);
  }
  const ok = validate(body);
  expect(ok, `${op.operationId} ${status} does not match openapi.yaml:\n${format(validate.errors)}\n${JSON.stringify(body, null, 2)}`).toBe(true);

  covered.add(`${op.operationId} ${status}`);
  return body as T;
}

/** Marks a non-JSON response (the event stream) as covered after the test checked it. */
export function markCovered(method: Method, template: string, status: number) {
  covered.add(`${findOperation(method, template).operationId} ${status}`);
}
