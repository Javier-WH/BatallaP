import { QueryInterface, DataTypes } from 'sequelize';

export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    await queryInterface.addColumn('bank_connections', 'accountKind', {
      // Which bank account row to open in the movements view
      // ('ahorro' | 'corriente'). Null = legacy / provider-wide.
      type: DataTypes.ENUM('ahorro', 'corriente'),
      allowNull: true,
    });
  },
  async down(queryInterface: QueryInterface): Promise<void> {
    await queryInterface.removeColumn('bank_connections', 'accountKind');
  },
};
