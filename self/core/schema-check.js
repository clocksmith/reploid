/** The structural check of tool input against its schema, shared by Zero's tools and the schema registry. */

/**
 * Validate a value against a JSON schema (simplified).
 * @param {*} value - Value to validate
 * @param {Object} schema - JSON schema
 * @returns {Object} { valid: boolean, errors: string[] }
 */
export const validateSchema = (value, schema) => {
  const errors = [];

  if (!schema || typeof schema !== 'object') {
    return { valid: true, errors: [] };
  }

  // Type check
  if (schema.type) {
    const actualType = Array.isArray(value) ? 'array' : typeof value;
    if (schema.type === 'object' && (value === null || actualType !== 'object')) {
      errors.push(`Expected object, got ${actualType}`);
    } else if (schema.type === 'array' && actualType !== 'array') {
      errors.push(`Expected array, got ${actualType}`);
    } else if (schema.type !== 'object' && schema.type !== 'array' && actualType !== schema.type) {
      errors.push(`Expected ${schema.type}, got ${actualType}`);
    }
  }

  // Required fields
  if (schema.required && Array.isArray(schema.required) && typeof value === 'object' && value !== null) {
    for (const key of schema.required) {
      if (!(key in value)) {
        errors.push(`Missing required field: ${key}`);
      }
    }
  }

  // Properties type check
  if (schema.properties && typeof value === 'object' && value !== null) {
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (key in value && propSchema.type) {
        const propType = Array.isArray(value[key]) ? 'array' : typeof value[key];
        if (propSchema.type !== propType && value[key] !== null) {
          errors.push(`Field ${key}: expected ${propSchema.type}, got ${propType}`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
};
