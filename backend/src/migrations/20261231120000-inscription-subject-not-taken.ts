import { QueryInterface, DataTypes } from 'sequelize';

// "No cursada": a repeater re-enrolls in every subject of the grade (so the section roster keeps its
// numbering) but only takes the ones he failed. The subjects he already passed are flagged per student.
export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    const columns = await queryInterface.describeTable('inscription_subjects');
    if (!columns.notTaken) {
      await queryInterface.addColumn('inscription_subjects', 'notTaken', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
    }
  },

  async down(queryInterface: QueryInterface): Promise<void> {
    await queryInterface.removeColumn('inscription_subjects', 'notTaken');
  },
};
