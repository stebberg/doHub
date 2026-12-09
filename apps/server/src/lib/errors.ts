/** Errors carry a code that the web app translates via `errors.<code>`. */
export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}
export const notFound = () => new ApiError(404, 'not_found');
export const forbidden = () => new ApiError(403, 'forbidden');
export const unauthorized = () => new ApiError(401, 'unauthorized');
export const badInput = () => new ApiError(400, 'invalid_input');
