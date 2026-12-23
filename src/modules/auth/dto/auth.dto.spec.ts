/**
 * Validation tests: bad input must be rejected before it reaches the service.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { LoginDto, ResetPasswordDto } from './auth.dto';

async function errorsFor(cls: any, body: object) {
  const errors = await validate(plainToInstance(cls, body) as object);
  return errors.map((e) => e.property);
}

describe('ResetPasswordDto', () => {
  it.each([['short', 'Ab1'], ['without a number', 'onlyletterspass'], ['without a letter', '1234567890123']])('rejects a password %s', async (_label, newPassword) => {
    expect(await errorsFor(ResetPasswordDto, { token: 'a-token', newPassword })).toContain('newPassword');
  });
});

describe('LoginDto', () => {
  it('rejects a missing password', async () => {
    expect(await errorsFor(LoginDto, { email: 'ada@chifoods.com', password: '' })).toContain('password');
  });

  it('trims and lowercases the email, and refuses a bad one', async () => {
    expect(plainToInstance(LoginDto, { email: '  Ada@ChiFoods.com ' }).email).toBe('ada@chifoods.com');
    expect(await errorsFor(LoginDto, { email: 'not-an-email', password: 'x' })).toContain('email');
  });
});
