import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { UpdateProfileDto } from './users.dto';

const refused = (age: number) =>
  validateSync(plainToInstance(UpdateProfileDto, { age })).some((e) => e.property === 'age');

describe('Feelmii is for adults', () => {
  it('takes an age from 18 to 80 only', () => {
    expect([5, 17, 81].map(refused)).toEqual([true, true, true]);
    expect([18, 26, 80].map(refused)).toEqual([false, false, false]);
  });
});
