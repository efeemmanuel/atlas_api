/**
 * Validation tests: bad input must be rejected before it reaches the service.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { LoginDto, RegisterDto } from './auth.dto';

const valid = {
  businessName: '  Chi Foods Ltd ',
  country: 'ng',
  fullName: 'Ada Okafor',
  email: '  Ada@ChiFoods.com ',
  password: 'Lagos2026secure',
};

async function errorsFor(cls: any, body: object) {
  const errors = await validate(plainToInstance(cls, body) as object);
  return errors.map((e) => e.property);
}

describe('RegisterDto', () => {
  it('accepts valid input and cleans it (trim, lowercase email, uppercase country)', async () => {
    const dto = plainToInstance(RegisterDto, valid);
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.email).toBe('ada@chifoods.com');
    expect(dto.businessName).toBe('Chi Foods Ltd');
    expect(dto.country).toBe('NG');
  });

  it.each([
    ['short password', { password: 'Ab1' }, 'password'],
    ['password without a number', { password: 'onlyletterspass' }, 'password'],
    ['password without a letter', { password: '1234567890123' }, 'password'],
    ['bad email', { email: 'not-an-email' }, 'email'],
    ['bad country', { country: 'Nigeria' }, 'country'],
    ['blank business name', { businessName: '   ' }, 'businessName'],
    ['bad phone', { phone: 'call me' }, 'phone'],
  ])('rejects %s', async (_label, change, field) => {
    expect(await errorsFor(RegisterDto, { ...valid, ...change })).toContain(field);
  });

  it('accepts a valid phone number', async () => {
    expect(await errorsFor(RegisterDto, { ...valid, phone: '+234 803 123 4567' })).toHaveLength(0);
  });
});

describe('LoginDto', () => {
  it('rejects a missing password', async () => {
    expect(await errorsFor(LoginDto, { email: 'ada@chifoods.com', password: '' })).toContain('password');
  });
});
