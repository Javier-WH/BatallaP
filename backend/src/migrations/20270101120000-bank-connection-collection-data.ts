import { QueryInterface, DataTypes } from 'sequelize';

// Public collection data of a receiving account (shown to representatives when they pay).
// None of these columns holds credentials.
const COLUMNS: Record<string, any> = {
  bankCode: { type: DataTypes.STRING(4), allowNull: true },
  accountNumber: { type: DataTypes.STRING(40), allowNull: true },
  holderName: { type: DataTypes.STRING(150), allowNull: true },
  holderDocument: { type: DataTypes.STRING(30), allowNull: true },
  mobilePhone: { type: DataTypes.STRING(30), allowNull: true },
};

export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    const existing = await queryInterface.describeTable('bank_connections');
    for (const [name, def] of Object.entries(COLUMNS)) {
      if (!existing[name]) await queryInterface.addColumn('bank_connections', name, def);
    }
  },

  async down(queryInterface: QueryInterface): Promise<void> {
    for (const name of Object.keys(COLUMNS)) await queryInterface.removeColumn('bank_connections', name);
  },
};
