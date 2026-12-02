import { QueryInterface, DataTypes } from 'sequelize';

// Lapso grade override: Control de Estudios can type the final grade of a subject
// in a lapso (students transferred mid-year arrive with a boletín from another
// school and no evaluations in the system). The flag lives on the lapso grade
// itself, so the sync skips it and every reader of subject_term_grades keeps
// working. Overrides are audited, so the audit log gets its own entity type.
const ENTITY_TYPES = ['qualification', 'subject_final_grade', 'historical_grade', 'inscription_subject_revision', 'pending_subject_encounter'];

export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    const columns = await queryInterface.describeTable('subject_term_grades');
    if (!columns.isOverride) {
      await queryInterface.addColumn('subject_term_grades', 'isOverride', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
    }
    if (!columns.overriddenBy) {
      await queryInterface.addColumn('subject_term_grades', 'overriddenBy', { type: DataTypes.INTEGER, allowNull: true });
    }
    if (!columns.overriddenAt) {
      await queryInterface.addColumn('subject_term_grades', 'overriddenAt', { type: DataTypes.DATE, allowNull: true });
    }
    if (queryInterface.sequelize.getDialect() === 'mysql') {
      const list = [...ENTITY_TYPES, 'term_grade_override'].map(t => `'${t}'`).join(',');
      await queryInterface.sequelize.query(`ALTER TABLE grade_change_logs MODIFY COLUMN entityType ENUM(${list}) NOT NULL`);
    }
  },

  async down(queryInterface: QueryInterface): Promise<void> {
    await queryInterface.sequelize.query("DELETE FROM grade_change_logs WHERE entityType = 'term_grade_override'");
    if (queryInterface.sequelize.getDialect() === 'mysql') {
      const list = ENTITY_TYPES.map(t => `'${t}'`).join(',');
      await queryInterface.sequelize.query(`ALTER TABLE grade_change_logs MODIFY COLUMN entityType ENUM(${list}) NOT NULL`);
    }
    await queryInterface.removeColumn('subject_term_grades', 'overriddenAt');
    await queryInterface.removeColumn('subject_term_grades', 'overriddenBy');
    await queryInterface.removeColumn('subject_term_grades', 'isOverride');
  },
};
