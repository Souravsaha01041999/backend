
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');
const OpenAI = require('openai');
const { toFile } = require('openai');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

const UPLOAD_DIR = path.join(__dirname, 'uploads');

// OpenAI Configuration
const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY
});

// Create required upload directory
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// MySQL Configuration
const db = mysql.createPool({
    socketPath: '/var/run/mysqld/mysqld.sock',
    // host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'try-shrt-with-ai',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

// CORS Configuration
app.use(cors({
    origin: '*'
}));

// JSON Response Configuration
app.use(express.json());

// Multer Configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_DIR);
    },
    filename: (req, file, cb) => {
        cb(null, file.originalname);
    }
});

// Memory storage for AI product image upload
const memoryStorage = multer.memoryStorage();

const upload = multer({
    storage: storage,
    limits: { fileSize: 20 * 1024 * 1024 }
});

const memoryUpload = multer({
    storage: memoryStorage,
    limits: { fileSize: 20 * 1024 * 1024 }
});

// Helper: Generate DDMMYYYYHHmmss
function getDateTime() {
    const now = new Date();

    const pad = (value) => String(value).padStart(2, '0');

    return (
        pad(now.getDate()) +
        pad(now.getMonth() + 1) +
        now.getFullYear() +
        pad(now.getHours()) +
        pad(now.getMinutes()) +
        pad(now.getSeconds())
    );
}

// Helper: Validate ID
function isValidId(id) {
    return typeof id === 'string' &&
        /^[a-zA-Z0-9_-]+$/.test(id);
}

// Helper: Find profile image
async function getProfileImage(id) {
    const [records] = await db.execute(
        'SELECT id, image FROM `data` WHERE id = ?',
        [id]
    );

    const record = records[0];

    if (!record) {
        return null;
    }

    const imagePath = path.join(UPLOAD_DIR, record.image);

    try {
        await fsp.access(imagePath);

        return {
            record,
            imagePath
        };
    } catch {
        return null;
    }
}

// Home API
app.get('/', (req, res) => {
    res.send('Server UP!');
});


// ==================================================
// API 1: UPLOAD PROFILE
// POST /upload-profile
// FormData: id, filedata
// ==================================================

app.post('/upload-profile', upload.single('filedata'), async (req, res) => {
    try {
        const { id } = req.body;

        if (!id || !isValidId(id) || !req.file) {
            return res.status(400).json({
                success: false,
                message: 'ID and filedata are required'
            });
        }

        const extension = path.extname(req.file.originalname).toLowerCase();

        const allowedFormats = ['.jpg', '.jpeg', '.png', '.webp'];

        if (!allowedFormats.includes(extension)) {
            await fsp.unlink(req.file.path).catch(() => { });

            return res.status(400).json({
                success: false,
                message: 'Only JPG, JPEG, PNG and WEBP images are allowed'
            });
        }

        // Check existing record in MySQL
        const [existingRecords] = await db.execute(
            'SELECT id, image FROM `data` WHERE id = ?',
            [id]
        );

        const filename = `${id}_${getDateTime()}${extension}`;
        const newPath = path.join(UPLOAD_DIR, filename);

        // Move uploaded image to uploads folder
        await fsp.rename(req.file.path, newPath);

        const newRecord = {
            id: id,
            image: filename
        };

        if (existingRecords.length > 0) {

            // Existing ID: Update image
            const oldFilename = existingRecords[0].image;
            const oldPath = path.join(UPLOAD_DIR, oldFilename);

            await db.execute(
                'UPDATE `data` SET image = ? WHERE id = ?',
                [filename, id]
            );

            // Delete previous image
            await fsp.unlink(oldPath).catch(() => { });

            return res.status(200).json({
                success: true,
                message: 'Profile image updated successfully',
                data: newRecord
            });

        } else {

            // New ID: Add new record
            await db.execute(
                'INSERT INTO `data` (id, image) VALUES (?, ?)',
                [id, filename]
            );

            return res.status(200).json({
                success: true,
                message: 'Profile image uploaded successfully',
                data: newRecord
            });
        }

    } catch (error) {
        console.error('Upload Profile Error:', error);

        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
});


// ==================================================
// API 2: GET IMAGE
// GET /get-image/:id
// ==================================================

app.get('/get-image/:id', async (req, res) => {
    try {
        const { id } = req.params;

        if (!id || !isValidId(id)) {
            return res.status(400).json({
                success: false,
                message: 'Valid ID is required'
            });
        }

        const profile = await getProfileImage(id);

        if (!profile) {
            return res.status(404).json({
                success: false,
                message: 'Profile image not found'
            });
        }

        const extension = path.extname(profile.record.image).toLowerCase();

        const mimeTypes = {
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.png': 'image/png',
            '.webp': 'image/webp'
        };

        res.setHeader(
            'Content-Type',
            mimeTypes[extension] || 'application/octet-stream'
        );

        res.setHeader(
            'Content-Disposition',
            `inline; filename="${profile.record.image}"`
        );

        return res.sendFile(profile.imagePath);

    } catch (error) {
        console.error('Get Image Error:', error);

        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
});


// ==================================================
// API 3: GENERATE VIRTUAL TRY-ON
// POST /generate
// FormData: id, filedata
// ==================================================

app.post('/generate', memoryUpload.single('filedata'), async (req, res) => {
    try {
        const { id } = req.body;

        if (!id || !isValidId(id) || !req.file) {
            return res.status(400).json({
                success: false,
                message: 'ID and filedata are required'
            });
        }

        // Find original profile image
        const profile = await getProfileImage(id);

        if (!profile) {
            return res.status(404).json({
                success: false,
                message: 'Profile image not found'
            });
        }

        // Allowed image formats
        const mimeTypes = {
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.png': 'image/png',
            '.webp': 'image/webp'
        };

        // Validate product image
        const allowedFormats = Object.values(mimeTypes);

        if (!allowedFormats.includes(req.file.mimetype)) {
            return res.status(400).json({
                success: false,
                message: 'Only JPG, PNG and WEBP images are allowed'
            });
        }

        // Get profile image extension and MIME type
        const profileExtension = path.extname(
            profile.record.image
        ).toLowerCase();

        const profileMimeType = mimeTypes[profileExtension];

        if (!profileMimeType) {
            return res.status(400).json({
                success: false,
                message: 'Unsupported profile image format'
            });
        }

        // Complete Virtual Try-On Prompt
        const prompt = `
# AI Virtual Try-On – Strict Clothing Replacement Only

I will first upload my personal photograph. After that, I will upload one or more e-commerce clothing product images (shirt, T-shirt, trousers, jeans, etc.).

Your task is to edit my original photograph by replacing ONLY the specified clothing with the exact clothing shown in the uploaded product images.

This is a clothing replacement task, NOT a photo regeneration task.

## 1. CRITICAL: Lock My Original Identity and Appearance

My uploaded personal photograph must remain the original and unchanged image.

Do not regenerate, redraw, retouch, enhance, reconstruct, or modify any part of my face or body.

Strictly preserve:

- Exact original face and facial identity.
- Eyes, nose, lips, eyebrows, ears, jawline, and facial structure.
- Original hairstyle, hairline, and facial hair.
- Original skin tone, complexion, and natural skin texture.
- Original body shape, body size, proportions, and height appearance.
- Neck, hands, arms, and all visible skin.
- Original facial expression and posture.

My face must remain pixel-identical to the original photograph wherever possible.

Do not apply beauty filters, face enhancement, skin smoothing, color correction, or AI face reconstruction.

## 2. Change ONLY the Requested Clothing

The ONLY permitted modification is replacing the specified clothing item.

For example:

- If I upload a shirt, replace ONLY my existing shirt.
- If I upload a T-shirt, replace ONLY my existing T-shirt.
- If I upload trousers or jeans, replace ONLY my existing trousers or jeans.
- If I upload multiple clothing items, replace only their corresponding clothing regions.

Everything outside the selected clothing area must remain untouched.

## 3. Exact E-commerce Product Matching

Carefully examine the uploaded product images and reproduce the clothing as accurately as possible.

Preserve:

- Exact original color and shade.
- Fabric texture and material appearance.
- Prints, patterns, graphics, and designs.
- Collar shape, neckline, and buttons.
- Sleeve length, sleeve design, and cuffs.
- Pockets, stitching, seams, and labels.
- Logos and other visible product details.
- Original cut, style, and fitting.

Do not redesign, recolor, simplify, or invent any clothing details.

## 4. Natural Clothing Replacement

Fit the new clothing naturally onto my existing body.

Ensure:
- Realistic fabric folds and wrinkles.
- Natural shadows and lighting.
- Correct shoulder and sleeve positioning.
- Proper collar and neckline alignment.
- Realistic waist and body fitting.
- Natural fabric tension according to my original posture.

The clothing must look genuinely worn, not pasted onto the photograph.

## 5. Preserve the Original Photograph

Keep all the following exactly as they appear in the uploaded photograph:

- Background and surroundings.
- Camera angle and perspective.
- Original lighting and exposure.
- Image composition and framing.
- Body posture and position.
- Face and facial expression.
- Skin color and overall image color tone.

Do not crop, zoom, rotate, resize, or change the photograph's aspect ratio.

## 6. Strict Editing Restrictions

DO NOT:
- Change or regenerate my face.
- Change my skin tone or complexion.
- Modify my body shape or proportions.
- Make me taller, shorter, slimmer, or muscular.
- Modify my hairstyle or facial hair.
- Change the background.
- Change the lighting or overall image brightness.
- Add accessories or additional clothing.
- Modify any area outside the selected clothing region.

## 7. Final Editing Priority

Follow this priority order:

1. Preserve my original face and identity.
2. Preserve my original skin tone and body appearance.
3. Preserve the original photograph and background.
4. Replace ONLY the requested clothing.
5. Match the uploaded e-commerce product as accurately as possible.

FINAL AND MOST IMPORTANT INSTRUCTION:

Treat my uploaded photograph as a locked original image. Perform a localized clothing-region edit only. Do not generate a new person or recreate the original photograph.

If replacing the clothing requires modifying any part of my face, skin, hands, or other body areas, do not modify those areas.

The final result must look like my original photograph with only my shirt, T-shirt, trousers, or other specifically requested clothing replaced.
`;

        // Prepare original profile image
        const profileBuffer = await fsp.readFile(
            profile.imagePath
        );

        const profileImage = await toFile(
            profileBuffer,
            profile.record.image,
            {
                type: profileMimeType
            }
        );

        // Prepare product image
        const productImage = await toFile(
            req.file.buffer,
            req.file.originalname,
            {
                type: req.file.mimetype
            }
        );

        // Send both images to OpenAI
        const aiResponse = await openai.images.edit({
            model: 'gpt-image-2.6-sunburst',
            image: [
                profileImage,
                productImage
            ],
            prompt: prompt,
            quality: 'high',
            output_format: 'png',
            size: 'auto'
        });

        // Get generated image
        const generatedImage = aiResponse.data[0].b64_json;

        if (!generatedImage) {
            throw new Error('AI did not return a generated image');
        }

        // Convert Base64 to image buffer
        const imageBuffer = Buffer.from(
            generatedImage,
            'base64'
        );

        // Send generated image directly to client
        res.setHeader('Content-Type', 'image/png');

        res.setHeader(
            'Content-Disposition',
            'inline; filename="virtual-try-on.png"'
        );

        return res.send(imageBuffer);

    } catch (error) {
        console.error('Generate API Error:', error);

        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
});


// Server Start
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
