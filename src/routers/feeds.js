const express = require('express');
const router = new express.Router();
const Post = require('../models/Post');
const Follow = require('../models/Follow');
const Like = require('../models/Like');
const Saved = require('../models/Saved');
const auth = require('../middleware/auth');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { GetObjectCommand, S3Client } = require('@aws-sdk/client-s3');

const s3 = new S3Client({
  credentials: {
    accessKeyId: process.env.ACCESS_KEY,
    secretAccessKey: process.env.SECRET_ACCESS_KEY,
  },
  region: process.env.BUCKET_REGION,
});

router.get('/feeds', auth, async (req, res) => {
  try {
    // Fetch the list of userIds that the current user is following
    const followings = await Follow.find(
      { follower: req.user._id },
      'following'
    );
    const userIds = followings.map((following) => following.following);

    // Determine the query to fetch posts
    const postQuery =
      userIds.length === 0
        ? { owner: { $ne: req.user._id } } // If not following anyone, show all posts except user's own
        : { owner: { $in: userIds } }; // Otherwise, show posts from followed users

    // Fetch posts with pagination
    const posts = await Post.find(postQuery)
      .populate('owner', ['name', 'username', 'avatarKey'])
      .sort({ createdAt: -1 })
      .skip(parseInt(req.query.skip))
      .limit(parseInt(req.query.limit));

    // Look up the viewer's likes and saves for the whole page in two queries
    // instead of two queries per post.
    const postIds = posts.map((p) => p._id);
    const [likes, saves] = await Promise.all([
      Like.find({ user: req.user._id, post: { $in: postIds } }, 'post').lean(),
      Saved.find({ user: req.user._id, post: { $in: postIds } }, 'post').lean(),
    ]);
    const likedIds = new Set(likes.map((l) => String(l.post)));
    const savedIds = new Set(saves.map((s) => String(s.post)));

    // Enhance posts with signed URLs and like/save status
    const enhancedPosts = await Promise.all(
      posts.map(async (postdoc) => {
        const post = postdoc.toObject();
        if (postdoc.owner && postdoc.owner.avatarURL) {
          post.owner.avatarURL = postdoc.owner.avatarURL;
        }
        if (post.imageName) {
          post.imageUrl = await getSignedUrl(
            s3,
            new GetObjectCommand({
              Bucket: process.env.BUCKET_NAME,
              Key: post.imageName,
            }),
            { expiresIn: 3600 }
          );
        }

        post.isLiked = likedIds.has(String(post._id));
        post.isSaved = savedIds.has(String(post._id));
        return post;
      })
    );

    res.status(200).json(enhancedPosts);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: 'Server Error' });
  }
});

module.exports = router;
