import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/trial/checkout')

export default route
export { route as POST }
