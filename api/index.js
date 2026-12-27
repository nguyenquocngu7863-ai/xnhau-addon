// Vercel serverless entry → handles /manifest.json, /configure, /catalog/*, /meta/*, /stream/*
import handler from '../server.mjs';

export default async function vercel(req, res) {
  return handler(req, res);
}
