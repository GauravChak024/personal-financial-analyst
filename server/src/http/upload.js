// One uploaded file, kept in memory, as req.file.
import multer from 'multer';
import { AppError, ValidationError } from '../lib/errors.js';

export function singleFile({ maxMb = 25, fields = 8 } = {}) {
  const read = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields } }).single('file');
  return (req, res, next) => read(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      return next(err.code === 'LIMIT_FILE_SIZE' ? new AppError(`file: larger than ${maxMb} MB`, { status: 413 }) : new ValidationError(`upload: ${err.message}`));
    }
    if (err) return next(err);
    return next(req.file ? undefined : new ValidationError('file: required'));
  });
}
