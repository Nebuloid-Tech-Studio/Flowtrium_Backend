import sequelize from '../config/database';
import { bootstrapData } from './index';

async function main(): Promise<void> {
  try {
    await sequelize.authenticate();
    console.log('Database connected');
    await bootstrapData();
  } catch (err) {
    console.error('Bootstrap failed:', err);
    process.exit(1);
  } finally {
    await sequelize.close();
  }
}

main();
