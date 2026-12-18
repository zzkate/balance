import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ValidationError } from 'class-validator';

/**
 * Validates GraphQL inputs through their `class-validator` decorators.
 * Unknown fields are rejected rather than ignored, and the error message
 * names the field: the default one would only say "Bad Request Exception".
 */
export function buildValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    exceptionFactory: (errors: ValidationError[]) =>
      new BadRequestException(errors.map(describe).join('; ')),
  });
}

function describe(error: ValidationError): string {
  const reasons = Object.values(error.constraints ?? {});
  return reasons.length > 0
    ? `${error.property}: ${reasons.join(', ')}`
    : `${error.property}: invalid`;
}
